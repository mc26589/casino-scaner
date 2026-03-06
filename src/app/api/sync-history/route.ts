import { NextResponse } from 'next/server';
import { GoogleSpreadsheet } from 'google-spreadsheet';
import { JWT } from 'google-auth-library';
import fs from 'fs';
import path from 'path';
// @ts-ignore
import whois from 'whois-json';

async function getWhoisData(domain: string) {
    try {
        const data = await whois(domain);
        const allKeys = Object.keys(data);
        const emailKey = allKeys.find(k => k.toLowerCase().includes('email'));
        const emailValue = emailKey ? data[emailKey] : '';

        return {
            registrar: data.registrar || data.registrarName || data.registrarUrl || 'N/A',
            registrantName: data.registrantName || data.registrant || data.adminName || 'N/A',
            registrantEmail: data.registrantEmail || data.registrantEmailAddress || emailValue || 'N/A'
        };
    } catch (error) {
        return { registrar: 'Error', registrantName: 'Error', registrantEmail: 'Error' };
    }
}

async function isDomainActive(domain: string): Promise<boolean> {
    try {
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 5000);
        const response = await fetch(`http://${domain}`, {
            method: 'HEAD',
            signal: controller.signal,
            headers: {
                'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/91.0.4472.124 Safari/537.36'
            }
        });
        clearTimeout(timeoutId);
        return true;
    } catch (error) {
        return false;
    }
}

const AFFILIATE_KEYWORDS = /affiliate|partner|referral|refer|associates|affiliates/i;
const AFFILIATE_PATHS = ['/affiliates', '/partners', '/affiliate-program', '/affiliate', '/partner-program'];

async function findAffiliateLink(domain: string): Promise<string> {
    const userAgent = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/91.0.4472.124 Safari/537.36';

    // Step 1: Scan homepage HTML for affiliate links
    try {
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 8000);
        const response = await fetch(`https://${domain}`, {
            signal: controller.signal,
            headers: { 'User-Agent': userAgent }
        });
        clearTimeout(timeoutId);

        if (response.ok) {
            const html = await response.text();
            // Find all href values and check for affiliate keywords
            const hrefRegex = /href=["']([^"']*)["']/gi;
            let match;
            while ((match = hrefRegex.exec(html)) !== null) {
                const href = match[1];
                if (AFFILIATE_KEYWORDS.test(href)) {
                    // Return absolute URL
                    if (href.startsWith('http')) return href;
                    return `https://${domain}${href.startsWith('/') ? '' : '/'}${href}`;
                }
            }
        }
    } catch (e) {
        // Homepage fetch failed, continue to path probing
    }

    // Step 2: Probe common affiliate paths
    for (const pathSuffix of AFFILIATE_PATHS) {
        try {
            const controller = new AbortController();
            const timeoutId = setTimeout(() => controller.abort(), 4000);
            const response = await fetch(`https://${domain}${pathSuffix}`, {
                method: 'HEAD',
                signal: controller.signal,
                headers: { 'User-Agent': userAgent },
                redirect: 'follow'
            });
            clearTimeout(timeoutId);
            if (response.ok) {
                return `https://${domain}${pathSuffix}`;
            }
        } catch (e) {
            // Path not found, continue
        }
    }

    return '';
}

export async function POST(request: Request) {
    const encoder = new TextEncoder();
    const stream = new ReadableStream({
        async start(controller) {
            const sendMsg = (msg: any) => {
                controller.enqueue(encoder.encode(JSON.stringify(msg) + '\n'));
            };

            try {
                sendMsg({ type: 'status', message: '🔍 Analyzing historical data...' });

                const historicalFile = path.join(process.cwd(), 'historical_domains.json');
                if (!fs.existsSync(historicalFile)) {
                    sendMsg({ type: 'error', message: 'Historical data not found. Please run the fetch script.' });
                    controller.close();
                    return;
                }

                const data = JSON.parse(fs.readFileSync(historicalFile, 'utf8'));
                if (!Array.isArray(data) || data.length === 0) {
                    sendMsg({ type: 'done', message: 'No domains available to sync.' });
                    controller.close();
                    return;
                }

                const serviceAccountEmail = process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL;
                const privateKey = process.env.GOOGLE_PRIVATE_KEY?.replace(/\\n/g, '\n');
                const sheetId = process.env.GOOGLE_SHEET_ID;

                if (!serviceAccountEmail || !privateKey || !sheetId) {
                    sendMsg({ type: 'error', message: 'Server configuration error.' });
                    controller.close();
                    return;
                }

                sendMsg({ type: 'status', message: '🌐 Connecting to Google Sheets...' });
                const serviceAccountAuth = new JWT({
                    email: serviceAccountEmail,
                    key: privateKey,
                    scopes: ['https://www.googleapis.com/auth/spreadsheets'],
                });

                const doc = new GoogleSpreadsheet(sheetId, serviceAccountAuth);
                await doc.loadInfo();
                const sheet = doc.sheetsByIndex[0];

                sendMsg({ type: 'status', message: '📂 Reading current database...' });
                const rows = await sheet.getRows();
                const existingDomains = new Set(rows.map(row => row.get('Domain')));

                const cutoffDate = new Date();
                cutoffDate.setDate(cutoffDate.getDate() - 180); // 6 months

                const STRICT_REGEX = /casino|poker|roulette|blackjack|baccarat|sportsbook|gamble|gambling|betting|1xbet|(?:^|[-.0-9])(bet|bets|slot|slots|win|wins|winner|spin|spins|vegas|crypto)(?:$|[-.0-9])/i;

                sendMsg({ type: 'status', message: '⚙️ Filtering missing domains (6 months, strict mode)...' });
                const missingDomains = data.filter((item: any) => {
                    const isNew = !existingDomains.has(item.domain);
                    const itemDate = new Date(item.live_date);
                    const isWithin6Months = itemDate >= cutoffDate;
                    const matchesStrict = STRICT_REGEX.test(item.domain);
                    return isNew && isWithin6Months && matchesStrict;
                });

                missingDomains.sort((a: any, b: any) => new Date(b.live_date).getTime() - new Date(a.live_date).getTime());

                // Use a smaller batch to prevent Vercel execution timeouts
                const batch = missingDomains.slice(0, 15);
                const remaining = missingDomains.length - batch.length;

                if (batch.length === 0) {
                    sendMsg({ type: 'done', message: 'All found domains are already synced!' });
                    controller.close();
                    return;
                }

                sendMsg({ type: 'status', message: `🚀 Processing batch of ${batch.length} domains... (${remaining} remaining in queue)` });
                const toAdd = [];

                for (let i = 0; i < batch.length; i++) {
                    const item = batch[i];
                    sendMsg({ type: 'status', message: `📡 Checking activity for: ${item.domain} (${i + 1}/${batch.length})...` });

                    const active = await isDomainActive(item.domain);
                    if (!active) {
                        sendMsg({ type: 'status', message: `❌ Offline: ${item.domain} (Skipping)` });
                        continue;
                    }

                    sendMsg({ type: 'status', message: `✅ Validating WHOIS for: ${item.domain}...` });
                    const whoisInfo = await getWhoisData(item.domain);

                    sendMsg({ type: 'status', message: `🤝 Searching affiliate program for: ${item.domain}...` });
                    const affiliateLink = await findAffiliateLink(item.domain);
                    if (affiliateLink) {
                        sendMsg({ type: 'status', message: `🎯 Found affiliate link: ${affiliateLink}` });
                    }

                    toAdd.push({
                        Domain: item.domain,
                        Timestamp: `[Incremental Sync] ${new Date().toLocaleString()}`,
                        DateLive: item.live_date.split(' ')[0],
                        Registrar: whoisInfo.registrar,
                        'Registrant Name': whoisInfo.registrantName,
                        'Registrant Email': whoisInfo.registrantEmail,
                        'Affiliate Link': affiliateLink
                    });

                    await new Promise(r => setTimeout(r, 200));
                }

                if (toAdd.length > 0) {
                    sendMsg({ type: 'status', message: `💾 Saving ${toAdd.length} active domains to Google Sheets...` });
                    await sheet.addRows(toAdd);
                    sendMsg({ type: 'done', message: `🎉 Successfully synced ${toAdd.length} domains! ${remaining > 0 ? `(${remaining} left)` : ''}` });
                } else {
                    sendMsg({ type: 'done', message: `No active domains were found in this batch. ${remaining > 0 ? `(${remaining} left to check)` : ''}` });
                }

                controller.close();
            } catch (error: any) {
                console.error('Error syncing history:', error);
                sendMsg({ type: 'error', message: `Sync failed: ${error.message || 'Unknown error'}` });
                controller.close();
            }
        }
    });

    return new Response(stream, {
        headers: {
            'Content-Type': 'application/x-ndjson',
            'Connection': 'keep-alive',
            'Cache-Control': 'no-cache'
        }
    });
}
