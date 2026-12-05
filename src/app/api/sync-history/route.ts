import { GoogleSpreadsheet } from 'google-spreadsheet';
import { JWT } from 'google-auth-library';
import fs from 'fs';
import path from 'path';
// @ts-ignore
import whois from 'whois-json';

// ─── State Management ─────────────────────────────────────────────────────────

interface SyncState {
    lastSyncDate: string;   // ISO date – resume point
    blacklist: string[];    // domains confirmed dead / not-casino
}

const STATE_FILE = path.join(process.cwd(), 'sync_state.json');

function loadState(): SyncState {
    try {
        if (fs.existsSync(STATE_FILE)) {
            return JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
        }
    } catch { /* corrupted – start fresh */ }
    return { lastSyncDate: '', blacklist: [] };
}

function saveState(state: SyncState) {
    fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2));
}

// ─── WHOIS helper ─────────────────────────────────────────────────────────────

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
    } catch {
        return { registrar: 'Error', registrantName: 'Error', registrantEmail: 'Error' };
    }
}

// ─── Casino Signature Detection ───────────────────────────────────────────────

interface CasinoAnalysis {
    isCasino: boolean;
    platform: string;
    license: string;
    affiliateLink: string;
    providers: string[];
}

const PLATFORM_SIGNATURES: Record<string, RegExp> = {
    'SoftSwiss': /softswiss|gcb\.js|gc-launcher|softswiss\.com/i,
    'BetConstruct': /betconstruct|springbuilder|betconstruct\.com/i,
    'EveryMatrix': /everymatrix|casinomodule|everymatrix\.com/i,
    'Aspire Global': /aspireglobal|ag-platform|aspireglobal\.com/i,
    'White Hat Gaming': /whitehatgaming|whg-|whgaming/i,
    'ProgressPlay': /progressplay|progressplay\.com/i,
    'GiG': /gig\.com|gamingig|gaming-innovation/i,
    'Dama N.V.': /damanv|hollycorn|dama\.n\.v/i,
    'TechSolutions': /techsolutions|tech-solutions-group/i,
    'Direx N.V.': /direx\.n\.v|direxnv/i,
    'Equinox Dynamic': /equinox\s*dynamic/i,
    'Curacao eGaming': /curacao.*egaming|ceg\.cw/i,
};

const PROVIDER_SIGNATURES: Record<string, RegExp> = {
    'Pragmatic Play': /pragmaticplay|ppgames|pragmatic\s*play/i,
    'Evolution': /evolution.*gaming|evo-games|ezugi|evolutiongaming/i,
    'NetEnt': /netent|netentcdn/i,
    'Microgaming': /microgaming|quickfire/i,
    'Play\'n GO': /playngo|play\s*n\s*go/i,
    'Betsoft': /betsoft|bframehtml5/i,
    'Playtech': /playtech|ptgaming/i,
    'Yggdrasil': /yggdrasil/i,
    'Red Tiger': /redtiger|red\s*tiger/i,
    'Nolimit City': /nolimitcity|nolimit\s*city/i,
    'Hacksaw': /hacksaw.*gaming|hacksawgaming/i,
    'Push Gaming': /pushgaming|push\s*gaming/i,
    'Relax Gaming': /relaxgaming|relax\s*gaming/i,
    'BGaming': /bgaming/i,
    'Spribe': /spribe/i,
    'Wazdan': /wazdan/i,
    'Endorphina': /endorphina/i,
    'Amatic': /amatic/i,
    'Habanero': /habanero/i,
    'Spinomenal': /spinomenal/i,
};

const LICENSE_SIGNATURES: Record<string, RegExp> = {
    'Curacao': /cura[cç]ao|antillephone|8048\/JAZ|certi-trust|curaçao/i,
    'MGA': /mga\/|malta\s*gaming|lga\/cls/i,
    'UKGC': /gambling\s*commission|ukgc|account\s*number.*\d{5}/i,
    'Kahnawake': /kahnawake/i,
    'Gibraltar': /gibraltar.*licensing|rgl\s*no/i,
    'Alderney': /alderney.*gambling|agcc/i,
    'Isle of Man': /isle\s*of\s*man|gsc\s*online/i,
    'Philippines': /pagcor/i,
    'Estonia': /estonian.*tax|emta/i,
    'Anjouan': /anjouan/i,
};

const CASINO_CONTENT_KEYWORDS = /\b(live\s*casino|slot\s*games?|free\s*spins|wagering|deposit\s*bonus|welcome\s*bonus|cashier|sportsbook|roulette|blackjack|baccarat|jackpot|no\s*deposit|play\s*now)\b/gi;

const AFFILIATE_KEYWORDS = /affiliate|partner|referral|refer|associates|affiliates/i;
const AFFILIATE_PATHS = ['/affiliates', '/partners', '/affiliate-program', '/affiliate', '/partner-program'];

const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';

// ─── Smart Pre-Filter ─────────────────────────────────────────────────────────
// Skip domains that are clearly NOT real casino sites (crt.sh noise)

const JUNK_DOMAIN_PATTERNS = [
    /\.hosted\.app$/,           // Firebase hosted apps / dev projects
    /\.pages\.dev$/,            // Cloudflare Pages dev projects
    /printrepair\.de$/,         // German spam domain farm
    /borsan\.de$/,              // German spam domain farm
    /kosmetik-stralsund\.de$/,  // German spam domain farm
    /wingforum\.de$/,           // German spam domain farm
    /ferienhaus-duemmer\.de$/,  // German spam domain farm
    /women-in-technology\.de$/, // German spam domain farm
    /kath-kirche-buehl\.de$/,   // German spam domain farm
    /menschistmensch\.de$/,     // German spam domain farm
    /menzenschwand\.eu$/,       // Spam domain farm
    /knomacons\.ro$/,           // Spam domain farm
    /congopetrole\.fr$/,        // Spam domain farm
    /ligue-aura-ffse\.fr$/,     // Spam domain farm
    /hamdah\.shop$/,            // Spam domain farm
    /el-bez\.shop$/,            // Spam domain farm
    /walkto\.ca$/,              // Spam domain farm
    /nip\.io$/,                 // Dev tool wildcard DNS
    /\.soulurns\.com$/,         // Spam domain
    /sweetearthorganicfarm\.com$/, // Spam domain
    /samsung-android-transfer\.com$/, // Spam domain
    /ukrainian-language\.com$/,  // Spam domain
    /\.gov\./,                  // Government sites
    /\.edu\./,                  // Education sites
    /\.gov$/,                   // Government TLDs
    /\.edu$/,                   // Education TLDs
];

function isJunkDomain(domain: string): boolean {
    // Skip if domain has too many dashes (usually spam/SEO junk)
    const dashCount = (domain.match(/--/g) || []).length;
    if (dashCount >= 2) return true;

    // Skip domains with extremely long subdomains (spam signals)
    const parts = domain.split('.');
    if (parts.some(p => p.length > 50)) return true;

    // Skip known junk patterns
    return JUNK_DOMAIN_PATTERNS.some(pattern => pattern.test(domain));
}

// ─── Quick Liveness Check ─────────────────────────────────────────────────────

async function isDomainAlive(domain: string): Promise<boolean> {
    try {
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 8000);
        const response = await fetch(`https://${domain}`, {
            signal: controller.signal,
            headers: { 'User-Agent': USER_AGENT },
            redirect: 'follow',
        });
        clearTimeout(timeoutId);
        return response.ok || response.status === 403; // 403 = site exists but blocks bots
    } catch {
        // Try HTTP as fallback
        try {
            const controller = new AbortController();
            const timeoutId = setTimeout(() => controller.abort(), 5000);
            const response = await fetch(`http://${domain}`, {
                signal: controller.signal,
                headers: { 'User-Agent': USER_AGENT },
                redirect: 'follow',
            });
            clearTimeout(timeoutId);
            return response.ok || response.status === 403;
        } catch {
            return false;
        }
    }
}

// ─── Casino Analysis ──────────────────────────────────────────────────────────

async function analyzeCasinoSite(domain: string): Promise<CasinoAnalysis> {
    const result: CasinoAnalysis = {
        isCasino: false,
        platform: '',
        license: '',
        affiliateLink: '',
        providers: [],
    };

    let html = '';
    try {
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 10000);
        const response = await fetch(`https://${domain}`, {
            signal: controller.signal,
            headers: { 'User-Agent': USER_AGENT }
        });
        clearTimeout(timeoutId);
        if (!response.ok) return result;
        html = await response.text();
    } catch {
        return result;
    }

    // Detect white-label platform
    for (const [name, regex] of Object.entries(PLATFORM_SIGNATURES)) {
        if (regex.test(html)) {
            result.platform = name;
            break;
        }
    }

    // Detect game providers
    for (const [name, regex] of Object.entries(PROVIDER_SIGNATURES)) {
        if (regex.test(html)) {
            result.providers.push(name);
        }
    }

    // Detect license
    for (const [name, regex] of Object.entries(LICENSE_SIGNATURES)) {
        if (regex.test(html)) {
            result.license = name;
            break;
        }
    }

    // Count casino content keywords
    const keywordMatches = html.match(CASINO_CONTENT_KEYWORDS) || [];

    // Determine if this is a real casino
    if (result.platform || result.providers.length >= 1 || (result.license && keywordMatches.length >= 3) || keywordMatches.length >= 5) {
        result.isCasino = true;
    }

    // If casino confirmed, search for affiliate link
    if (result.isCasino) {
        const hrefRegex = /href=["']([^"']*)["']/gi;
        let match;
        while ((match = hrefRegex.exec(html)) !== null) {
            const href = match[1];
            if (AFFILIATE_KEYWORDS.test(href)) {
                result.affiliateLink = href.startsWith('http') ? href : `https://${domain}${href.startsWith('/') ? '' : '/'}${href}`;
                break;
            }
        }

        if (!result.affiliateLink) {
            for (const p of AFFILIATE_PATHS) {
                try {
                    const ctrl = new AbortController();
                    const tid = setTimeout(() => ctrl.abort(), 4000);
                    const resp = await fetch(`https://${domain}${p}`, {
                        method: 'HEAD', signal: ctrl.signal,
                        headers: { 'User-Agent': USER_AGENT }, redirect: 'follow'
                    });
                    clearTimeout(tid);
                    if (resp.ok) { result.affiliateLink = `https://${domain}${p}`; break; }
                } catch { /* skip */ }
            }
        }
    }

    return result;
}

// ─── Main Endpoint ────────────────────────────────────────────────────────────

const MAX_RUNTIME_MS = 4.5 * 60 * 1000; // 4.5 minutes (safe for Vercel/local)

export async function POST() {
    const encoder = new TextEncoder();
    const stream = new ReadableStream({
        async start(controller) {
            const sendMsg = (msg: any) => {
                controller.enqueue(encoder.encode(JSON.stringify(msg) + '\n'));
            };

            const startTime = Date.now();
            const isTimeUp = () => (Date.now() - startTime) > MAX_RUNTIME_MS;

            try {
                sendMsg({ type: 'status', message: '🔍 Loading state & historical data...' });

                // ── Load state ──
                const state = loadState();
                const blacklistSet = new Set(state.blacklist);

                // ── Load historical domains ──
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

                // ── Connect to Google Sheets ──
                const serviceAccountEmail = process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL;
                const privateKey = process.env.GOOGLE_PRIVATE_KEY?.replace(/\\n/g, '\n');
                const sheetId = process.env.GOOGLE_SHEET_ID;

                if (!serviceAccountEmail || !privateKey || !sheetId) {
                    sendMsg({ type: 'error', message: 'Server configuration error (missing Google credentials).' });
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

                // ── Filter candidates ──
                const STRICT_REGEX = /casino|poker|roulette|blackjack|baccarat|sportsbook|gamble|gambling|betting|1xbet|igaming|jackpot|lucky|lotto|lottery|777|pokies|punt|wager|croupier|(?:^|[-.0-9])(bet|bets|slot|slots|win|wins|winner|spin|spins|vegas|crypto|play|game|games|bonus|cash|gold|fortune|royal|king|diamond|joker)(?:$|[-.0-9])/i;

                const lastSyncDate = state.lastSyncDate ? new Date(state.lastSyncDate) : null;

                sendMsg({ type: 'status', message: `⚙️ Filtering ${data.length} historical domains...${lastSyncDate ? ` (from ${lastSyncDate.toISOString().split('T')[0]})` : ' (full scan)'}` });

                const candidates = data.filter((item: any) => {
                    // Skip if already in Sheets
                    if (existingDomains.has(item.domain)) return false;
                    // Skip if blacklisted
                    if (blacklistSet.has(item.domain)) return false;
                    // Skip if doesn't match casino keywords
                    if (!STRICT_REGEX.test(item.domain)) return false;
                    // Skip junk domains (spam, dev projects, gov, edu)
                    if (isJunkDomain(item.domain)) return false;
                    // If we have a lastSyncDate, only process newer domains
                    if (lastSyncDate) {
                        const itemDate = new Date(item.live_date);
                        if (itemDate <= lastSyncDate) return false;
                    }
                    return true;
                });

                // Sort newest first
                candidates.sort((a: any, b: any) => new Date(b.live_date).getTime() - new Date(a.live_date).getTime());

                sendMsg({ type: 'status', message: `📊 Found ${candidates.length} new domains to scan (${blacklistSet.size} already blacklisted)` });

                if (candidates.length === 0) {
                    sendMsg({ type: 'done', message: `✅ All caught up! No new domains to process. (${blacklistSet.size} blacklisted, ${existingDomains.size} in Sheets)` });
                    controller.close();
                    return;
                }

                // ── Process all candidates ──
                let addedCount = 0;
                let blacklistedCount = 0;
                let scannedCount = 0;
                let latestActiveDate = state.lastSyncDate;
                const toAdd: any[] = [];

                for (let i = 0; i < candidates.length; i++) {
                    // Check time limit
                    if (isTimeUp()) {
                        sendMsg({ type: 'status', message: `⏰ Time limit reached. Processed ${scannedCount}/${candidates.length}. Remaining will be handled on next sync.` });
                        break;
                    }

                    const item = candidates[i];
                    scannedCount++;

                    sendMsg({ type: 'progress', message: `🔎 [${scannedCount}/${candidates.length}] Checking: ${item.domain}`, scanned: scannedCount, total: candidates.length, added: addedCount, blacklisted: blacklistedCount });

                    // ── Step 1: Quick liveness check ──
                    const alive = await isDomainAlive(item.domain);
                    if (!alive) {
                        blacklistSet.add(item.domain);
                        blacklistedCount++;
                        sendMsg({ type: 'progress', message: `💀 Dead: ${item.domain} → blacklisted`, scanned: scannedCount, total: candidates.length, added: addedCount, blacklisted: blacklistedCount });
                        continue;
                    }

                    // ── Step 2: Casino analysis ──
                    const analysis = await analyzeCasinoSite(item.domain);
                    if (!analysis.isCasino) {
                        blacklistSet.add(item.domain);
                        blacklistedCount++;
                        sendMsg({ type: 'progress', message: `⛔ Not a casino: ${item.domain} → blacklisted`, scanned: scannedCount, total: candidates.length, added: addedCount, blacklisted: blacklistedCount });
                        continue;
                    }

                    // ── Step 3: WHOIS data ──
                    const whoisInfo = await getWhoisData(item.domain);

                    // ── Step 4: Save to batch ──
                    toAdd.push({
                        Domain: item.domain,
                        Timestamp: `[Sync] ${new Date().toLocaleString()}`,
                        DateLive: item.live_date.split('T')[0],
                        Registrar: whoisInfo.registrar,
                        'Registrant Name': whoisInfo.registrantName,
                        'Registrant Email': whoisInfo.registrantEmail,
                        'Platform': analysis.platform || '',
                        'License': analysis.license || '',
                        'Providers': analysis.providers.slice(0, 5).join(', '),
                        'Affiliate Link': analysis.affiliateLink
                    });
                    addedCount++;

                    // Update latest active date
                    if (!latestActiveDate || item.live_date > latestActiveDate) {
                        latestActiveDate = item.live_date;
                    }

                    const info = [
                        analysis.platform ? `Platform: ${analysis.platform}` : '',
                        analysis.license ? `License: ${analysis.license}` : '',
                        analysis.providers.length > 0 ? `Providers: ${analysis.providers.slice(0, 3).join(', ')}` : '',
                    ].filter(Boolean).join(' | ');

                    sendMsg({ type: 'progress', message: `🎰 Casino confirmed: ${item.domain} — ${info}`, scanned: scannedCount, total: candidates.length, added: addedCount, blacklisted: blacklistedCount });

                    // Save to Sheets in batches of 10 to avoid losing data on crash
                    if (toAdd.length >= 10) {
                        sendMsg({ type: 'status', message: `💾 Saving batch of ${toAdd.length} to Google Sheets...` });
                        await sheet.addRows(toAdd);
                        toAdd.length = 0; // clear batch
                    }

                    // Small delay to be nice to target servers
                    await new Promise(r => setTimeout(r, 200));
                }

                // Save remaining batch
                if (toAdd.length > 0) {
                    sendMsg({ type: 'status', message: `💾 Saving final batch of ${toAdd.length} to Google Sheets...` });
                    await sheet.addRows(toAdd);
                }

                // ── Save state ──
                state.blacklist = Array.from(blacklistSet);
                if (latestActiveDate) {
                    state.lastSyncDate = latestActiveDate;
                }
                saveState(state);

                const remaining = candidates.length - scannedCount;
                sendMsg({
                    type: 'done',
                    message: `🎉 Sync complete! Scanned: ${scannedCount} | Added: ${addedCount} casinos | Blacklisted: ${blacklistedCount}${remaining > 0 ? ` | ${remaining} remaining (click again to continue)` : ''} | Total blacklist: ${blacklistSet.size}`
                });

                controller.close();
            } catch (error: any) {
                console.error('Error syncing history:', error);
                // Save state even on error to preserve blacklist progress
                try {
                    const state = loadState();
                    saveState(state);
                } catch { /* ignore save errors */ }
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
