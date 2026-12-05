"""
Daily Casino Domain Scraper
============================
Fetches newly registered domains from whoisextractor/newly-registered-domains,
filters for online casino/gambling sites, and saves results to Google Sheets.

Designed to run daily via GitHub Actions.
"""

import os
import re
import csv
import json
import io
import logging
from datetime import datetime, timedelta
from typing import Generator

import requests
import gspread
from google.oauth2.service_account import Credentials

# ─── Configuration ─────────────────────────────────────────────────────────────

logging.basicConfig(level=logging.INFO, format='%(asctime)s - %(levelname)s - %(message)s')
logger = logging.getLogger(__name__)

# Casino/gambling keyword regex for domain name filtering
CASINO_REGEX = re.compile(
    r'casino|poker|roulette|blackjack|baccarat|sportsbook|gamble|gambling|betting|'
    r'1xbet|igaming|jackpot|lucky|lotto|lottery|777|888|pokies|punt|wager|croupier|dice|crash|'
    r'(?:^|[-.0-9])(?:bet|bets|slot|slots|win|wins|winner|spin|spins|vegas|crypto|play|bonus|fortune|royal|king|diamond|joker)(?:$|[-.0-9])',
    re.IGNORECASE
)

# Gambling-related TLDs
GAMBLING_TLDS = {'.bet', '.casino', '.vip', '.games', '.poker', '.bingo'}

# Junk domain patterns to skip (known spam farms, dev projects, etc.)
JUNK_PATTERNS = [
    re.compile(r'\.hosted\.app$', re.IGNORECASE),
    re.compile(r'\.pages\.dev$', re.IGNORECASE),
    re.compile(r'\.vercel\.app$', re.IGNORECASE),
    re.compile(r'\.netlify\.app$', re.IGNORECASE),
    re.compile(r'\.herokuapp\.com$', re.IGNORECASE),
    re.compile(r'\.gov\.', re.IGNORECASE),
    re.compile(r'\.edu\.', re.IGNORECASE),
    re.compile(r'\.gov$', re.IGNORECASE),
    re.compile(r'\.edu$', re.IGNORECASE),
    re.compile(r'--.*--', re.IGNORECASE),  # Multiple double-dashes = spam
]

# Data source URL template
DATA_URL_TEMPLATE = (
    "https://raw.githubusercontent.com/whoisextractor/"
    "newly-registered-domains/main/newly_registered_domains_{date}.csv"
)

# Fallback: yesterday's file name
DATA_URL_YESTERDAY = (
    "https://raw.githubusercontent.com/whoisextractor/"
    "newly-registered-domains/main/newly_registered_domains_yesterday.csv"
)

# Google Sheets column headers (must match the existing sheet structure)
SHEET_HEADERS = [
    'Domain', 'Timestamp', 'DateLive', 'Registrar',
    'Registrant Name', 'Registrant Email',
    'Platform', 'License', 'Providers', 'Affiliate Link'
]


# ─── Data Fetching (memory-efficient streaming) ───────────────────────────────

def fetch_domains_csv(date_str: str | None = None) -> Generator[dict, None, None]:
    """
    Download and stream-parse the daily CSV file.
    Yields one domain dict at a time to handle 300k+ lines efficiently.
    """
    # Try date-specific URL first, then fallback to "yesterday"
    urls_to_try = []
    if date_str:
        urls_to_try.append(DATA_URL_TEMPLATE.format(date=date_str))
    urls_to_try.append(DATA_URL_YESTERDAY)

    response = None
    for url in urls_to_try:
        logger.info(f"Trying to fetch: {url}")
        try:
            resp = requests.get(url, stream=True, timeout=60)
            if resp.status_code == 200:
                response = resp
                logger.info(f"Successfully fetched from: {url}")
                break
            else:
                logger.warning(f"Got status {resp.status_code} from {url}")
        except requests.RequestException as e:
            logger.warning(f"Error fetching {url}: {e}")

    if response is None:
        logger.error("Failed to fetch domain list from any source")
        return

    # Stream-parse CSV line by line (memory efficient for 300k+ rows)
    content = response.text
    reader = csv.DictReader(io.StringIO(content))

    for row in reader:
        domain = row.get('domain_name', '').strip().lower()
        tld = row.get('tld', '').strip().lower()
        reg_date = row.get('registration_date', '').strip()

        if domain:
            yield {
                'domain': domain,
                'tld': tld,
                'registration_date': reg_date
            }


# ─── Filtering ─────────────────────────────────────────────────────────────────

def is_casino_domain(domain: str, tld: str) -> bool:
    """
    Check if a domain is likely related to online casinos/gambling.
    Uses keyword regex on domain name + gambling TLD check.
    """
    # Check gambling TLDs
    if tld in GAMBLING_TLDS:
        return True

    # Check keyword regex
    if CASINO_REGEX.search(domain):
        return True

    return False


def is_junk_domain(domain: str) -> bool:
    """Skip known spam/dev/hosting domains."""
    for pattern in JUNK_PATTERNS:
        if pattern.search(domain):
            return True
    # Skip very long domains (usually spam)
    if len(domain) > 80:
        return True
    return False


# ─── Quick Liveness Check ─────────────────────────────────────────────────────

def is_domain_alive(domain: str) -> bool:
    """Quick HTTP check to see if domain responds."""
    headers = {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) '
                       'AppleWebKit/537.36 (KHTML, like Gecko) '
                       'Chrome/120.0.0.0 Safari/537.36'
    }
    for protocol in ['https', 'http']:
        try:
            resp = requests.head(
                f"{protocol}://{domain}",
                timeout=8,
                headers=headers,
                allow_redirects=True
            )
            if resp.status_code < 500:
                return True
        except requests.RequestException:
            continue
    return False


# ─── Google Sheets Integration ─────────────────────────────────────────────────

def connect_to_sheet(credentials_json: str, sheet_id: str) -> gspread.Spreadsheet:
    """Authenticate with Google Sheets using Service Account credentials."""
    creds_dict = json.loads(credentials_json)
    scopes = [
        'https://www.googleapis.com/auth/spreadsheets',
        'https://www.googleapis.com/auth/drive'
    ]
    creds = Credentials.from_service_account_info(creds_dict, scopes=scopes)
    client = gspread.authorize(creds)
    return client.open_by_key(sheet_id)


def get_existing_domains(sheet: gspread.Worksheet) -> set:
    """Get all existing domains from the sheet to prevent duplicates."""
    try:
        # Get the Domain column (column A)
        domain_col = sheet.col_values(1)
        return set(d.lower().strip() for d in domain_col if d)
    except Exception as e:
        logger.warning(f"Error reading existing domains: {e}")
        return set()


def append_domains(sheet: gspread.Worksheet, domains: list[dict]):
    """Batch-append new domains to the sheet."""
    if not domains:
        return

    rows = []
    for d in domains:
        rows.append([
            d['domain'],                                         # Domain
            f"[Daily Scraper] {datetime.now().isoformat()}",     # Timestamp
            d['registration_date'],                              # DateLive
            '',                                                  # Registrar (filled later by Full Sync)
            '',                                                  # Registrant Name
            '',                                                  # Registrant Email
            '',                                                  # Platform (filled later)
            '',                                                  # License (filled later)
            '',                                                  # Providers (filled later)
            ''                                                   # Affiliate Link (filled later)
        ])

    # Batch append (much faster than row-by-row)
    sheet.append_rows(rows, value_input_option='USER_ENTERED')
    logger.info(f"Appended {len(rows)} new domains to Google Sheets")


# ─── Main Pipeline ─────────────────────────────────────────────────────────────

def main():
    """Main entry point for the daily scraper pipeline."""
    logger.info("=" * 60)
    logger.info("Casino Domain Daily Scraper - Starting")
    logger.info("=" * 60)

    # ── Config from environment ──
    credentials_json = os.environ.get('GOOGLE_CREDENTIALS_JSON')
    sheet_id = os.environ.get('GOOGLE_SHEET_ID')

    if not credentials_json or not sheet_id:
        logger.error(
            "Missing required environment variables: "
            "GOOGLE_CREDENTIALS_JSON and/or GOOGLE_SHEET_ID"
        )
        return

    # ── Calculate date ──
    yesterday = datetime.now() - timedelta(days=1)
    date_str = yesterday.strftime('%Y-%m-%d')
    logger.info(f"Looking for domains registered on: {date_str}")

    # ── Connect to Google Sheets ──
    logger.info("Connecting to Google Sheets...")
    try:
        spreadsheet = connect_to_sheet(credentials_json, sheet_id)
        worksheet = spreadsheet.sheet1
    except Exception as e:
        logger.error(f"Failed to connect to Google Sheets: {e}")
        return

    # ── Get existing domains to prevent duplicates ──
    logger.info("Loading existing domains from sheet...")
    existing_domains = get_existing_domains(worksheet)
    logger.info(f"Found {len(existing_domains)} existing domains in sheet")

    # ── Fetch and filter domains ──
    logger.info("Fetching newly registered domains...")
    total_fetched = 0
    matched_domains = 0
    junk_skipped = 0
    duplicate_skipped = 0
    alive_checked = 0
    dead_count = 0
    new_domains = []

    for entry in fetch_domains_csv(date_str):
        total_fetched += 1

        if total_fetched % 50000 == 0:
            logger.info(f"  Processed {total_fetched} domains so far...")

        domain = entry['domain']
        tld = entry['tld']

        # Skip junk domains
        if is_junk_domain(domain):
            junk_skipped += 1
            continue

        # Check if domain matches casino/gambling pattern
        if not is_casino_domain(domain, tld):
            continue

        matched_domains += 1

        # Skip duplicates
        if domain in existing_domains:
            duplicate_skipped += 1
            continue

        # Quick liveness check (only for matched, non-duplicate domains)
        alive_checked += 1
        if not is_domain_alive(domain):
            dead_count += 1
            continue

        new_domains.append({
            'domain': domain,
            'tld': tld,
            'registration_date': entry['registration_date']
        })

        # Also add to existing set to prevent duplicates within this batch
        existing_domains.add(domain)

    logger.info(f"\n{'=' * 60}")
    logger.info(f"RESULTS SUMMARY:")
    logger.info(f"  Total domains processed: {total_fetched:,}")
    logger.info(f"  Junk domains skipped:    {junk_skipped:,}")
    logger.info(f"  Casino keyword matches:  {matched_domains:,}")
    logger.info(f"  Duplicates skipped:      {duplicate_skipped:,}")
    logger.info(f"  Liveness checked:        {alive_checked:,}")
    logger.info(f"  Dead domains:            {dead_count:,}")
    logger.info(f"  NEW domains to add:      {len(new_domains):,}")
    logger.info(f"{'=' * 60}\n")

    # ── Save to Google Sheets ──
    if new_domains:
        logger.info(f"Saving {len(new_domains)} new domains to Google Sheets...")
        try:
            # Append in batches of 100 to stay within API limits
            batch_size = 100
            for i in range(0, len(new_domains), batch_size):
                batch = new_domains[i:i + batch_size]
                append_domains(worksheet, batch)
                logger.info(f"  Saved batch {i // batch_size + 1} ({len(batch)} domains)")
        except Exception as e:
            logger.error(f"Error saving to Google Sheets: {e}")
            return
    else:
        logger.info("No new casino domains found today.")

    logger.info("Daily scraper pipeline complete! ✅")


if __name__ == '__main__':
    main()
