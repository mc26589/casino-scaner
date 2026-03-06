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

// ─── Casino Signature Detection ───────────────────────────────────────────

interface CasinoAnalysis {
    isCasino: boolean;
    platform: string;
    license: string;
    affiliateLink: string;
    providers: string[];
}

// White-label platform signatures (name → patterns to search in HTML)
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

// Game provider signatures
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

// License / regulator signatures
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

// Casino content keywords (need multiple matches to confirm)
const CASINO_CONTENT_KEYWORDS = /\b(live\s*casino|slot\s*games?|free\s*spins|wagering|deposit\s*bonus|welcome\s*bonus|cashier|sportsbook|roulette|blackjack|baccarat|jackpot|no\s*deposit|play\s*now)\b/gi;

const AFFILIATE_KEYWORDS = /affiliate|partner|referral|refer|associates|affiliates/i;
const AFFILIATE_PATHS = ['/affiliates', '/partners', '/affiliate-program', '/affiliate', '/partner-program'];

const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/91.0.4472.124 Safari/537.36';

async function analyzeCasinoSite(domain: string): Promise<CasinoAnalysis> {
    const result: CasinoAnalysis = {
        isCasino: false,
        platform: '',
        license: '',
        affiliateLink: '',
        providers: [],
    };

    // Step 1: Fetch homepage HTML
    let html = '';
    try {
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 10000);
        const response = await fetch(`https://${domain}`, {
            signal: controller.signal,
            headers: { 'User-Agent': USER_AGENT }
        });
        clearTimeout(timeoutId);
        if (!response.ok) return result; // Site not accessible
        html = await response.text();
    } catch (e) {
        return result; // Site offline
    }

    const htmlLower = html.toLowerCase();

    // Step 2: Detect white-label platform
    for (const [name, regex] of Object.entries(PLATFORM_SIGNATURES)) {
        if (regex.test(html)) {
            result.platform = name;
            break;
        }
    }

    // Step 3: Detect game providers
    for (const [name, regex] of Object.entries(PROVIDER_SIGNATURES)) {
        if (regex.test(html)) {
            result.providers.push(name);
        }
    }

    // Step 4: Detect license
    for (const [name, regex] of Object.entries(LICENSE_SIGNATURES)) {
        if (regex.test(html)) {
            result.license = name;
            break;
        }
    }

    // Step 5: Count casino content keywords
    const keywordMatches = html.match(CASINO_CONTENT_KEYWORDS) || [];

    // Step 6: Determine if this is a real casino
    // Must have at least ONE of: platform, game provider, or (license + 3 keywords)
    if (result.platform || result.providers.length >= 1 || (result.license && keywordMatches.length >= 3) || keywordMatches.length >= 5) {
        result.isCasino = true;
    }

    // Step 7: If casino confirmed, search for affiliate link
    if (result.isCasino) {
        // Scan HTML href attributes
        const hrefRegex = /href=["']([^"']*)["']/gi;
        let match;
        while ((match = hrefRegex.exec(html)) !== null) {
            const href = match[1];
            if (AFFILIATE_KEYWORDS.test(href)) {
                result.affiliateLink = href.startsWith('http') ? href : `https://${domain}${href.startsWith('/') ? '' : '/'}${href}`;
                break;
            }
        }

        // If not found in HTML, probe common paths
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
                } catch (e) { /* skip */ }
            }
        }
    }

    return result;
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

                const STRICT_REGEX = /casino|poker|roulette|blackjack|baccarat|sportsbook|gamble|gambling|betting|1xbet|igaming|jackpot|lucky|lotto|lottery|777|pokies|punt|wager|croupier|(?:^|[-.0-9])(bet|bets|slot|slots|win|wins|winner|spin|spins|vegas|crypto|play|game|games|bonus|cash|gold|fortune|royal|king|diamond|joker)(?:$|[-.0-9])/i;

                // Find ALL matching domains not yet in the sheet (full rescan of history)
                sendMsg({ type: 'status', message: `⚙️ Scanning all ${data.length} historical domains against extended keywords...` });
                const missingDomains = data.filter((item: any) => {
                    const isNew = !existingDomains.has(item.domain);
                    const matchesRegex = STRICT_REGEX.test(item.domain);
                    return isNew && matchesRegex;
                });

                missingDomains.sort((a: any, b: any) => new Date(b.live_date).getTime() - new Date(a.live_date).getTime());

                sendMsg({ type: 'status', message: `📊 Found ${missingDomains.length} unscanned domains matching keywords` });

                // Use a smaller batch to prevent Vercel execution timeouts
                const batch = missingDomains.slice(0, 15);
                const remaining = missingDomains.length - batch.length;

                // ─── Phase 1: Add new domains ─────────────────────────────────
                sendMsg({ type: 'status', message: `🚀 Phase 1: Processing ${batch.length} new domains... (${remaining} remaining in queue)` });
                const toAdd = [];

                for (let i = 0; i < batch.length; i++) {
                    const item = batch[i];
                    sendMsg({ type: 'status', message: `🔎 Analyzing: ${item.domain} (${i + 1}/${batch.length})...` });

                    const analysis = await analyzeCasinoSite(item.domain);

                    if (!analysis.isCasino) {
                        sendMsg({ type: 'status', message: `⛔ Not a casino: ${item.domain} (Skipping)` });
                        continue;
                    }

                    const detectedInfo = [
                        analysis.platform ? `Platform: ${analysis.platform}` : '',
                        analysis.license ? `License: ${analysis.license}` : '',
                        analysis.providers.length > 0 ? `Providers: ${analysis.providers.slice(0, 3).join(', ')}` : '',
                    ].filter(Boolean).join(' | ');
                    sendMsg({ type: 'status', message: `🎰 Confirmed casino: ${item.domain} — ${detectedInfo}` });

                    sendMsg({ type: 'status', message: `✅ Validating WHOIS for: ${item.domain}...` });
                    const whoisInfo = await getWhoisData(item.domain);

                    toAdd.push({
                        Domain: item.domain,
                        Timestamp: `[Incremental Sync] ${new Date().toLocaleString()}`,
                        DateLive: item.live_date.split(' ')[0],
                        Registrar: whoisInfo.registrar,
                        'Registrant Name': whoisInfo.registrantName,
                        'Registrant Email': whoisInfo.registrantEmail,
                        'Platform': analysis.platform || '',
                        'License': analysis.license || '',
                        'Providers': analysis.providers.slice(0, 5).join(', '),
                        'Affiliate Link': analysis.affiliateLink
                    });

                    await new Promise(r => setTimeout(r, 200));
                }

                if (toAdd.length > 0) {
                    sendMsg({ type: 'status', message: `💾 Saving ${toAdd.length} new verified casinos...` });
                    await sheet.addRows(toAdd);
                    sendMsg({ type: 'status', message: `✅ Added ${toAdd.length} new domains.` });
                } else {
                    sendMsg({ type: 'status', message: `📭 No new verified casinos in this batch.` });
                }

                // ─── Phase 2: Update existing rows missing Platform/License ───
                sendMsg({ type: 'status', message: '🔄 Phase 2: Updating existing rows missing casino data...' });
                const rowsToUpdate = rows.filter(row => {
                    const domain = row.get('Domain');
                    const hasPlatform = row.get('Platform');
                    const hasLicense = row.get('License');
                    const hasProviders = row.get('Providers');
                    // Update rows that exist but have no platform/license/providers data
                    return domain && !hasPlatform && !hasLicense && !hasProviders;
                });

                const updateBatch = rowsToUpdate.slice(0, 10); // Max 10 per run to avoid timeouts
                let updatedCount = 0;

                for (let i = 0; i < updateBatch.length; i++) {
                    const row = updateBatch[i];
                    const domain = row.get('Domain');
                    sendMsg({ type: 'status', message: `🔄 Re-analyzing existing: ${domain} (${i + 1}/${updateBatch.length})...` });

                    const analysis = await analyzeCasinoSite(domain);

                    if (analysis.isCasino) {
                        row.set('Platform', analysis.platform || '');
                        row.set('License', analysis.license || '');
                        row.set('Providers', analysis.providers.slice(0, 5).join(', '));
                        if (!row.get('Affiliate Link') && analysis.affiliateLink) {
                            row.set('Affiliate Link', analysis.affiliateLink);
                        }
                        await row.save();
                        updatedCount++;
                        const info = [analysis.platform, analysis.license].filter(Boolean).join(' | ') || 'keywords detected';
                        sendMsg({ type: 'status', message: `🎰 Updated: ${domain} — ${info}` });
                    } else {
                        // Mark as checked but not a casino to avoid re-checking
                        row.set('Platform', 'N/A');
                        await row.save();
                        sendMsg({ type: 'status', message: `⛔ ${domain} — not verified as casino (marked N/A)` });
                    }

                    await new Promise(r => setTimeout(r, 300));
                }

                const totalUpdated = toAdd.length + updatedCount;
                const remainingToUpdate = rowsToUpdate.length - updateBatch.length;
                sendMsg({ type: 'done', message: `🎉 Done! Added ${toAdd.length} new casinos, updated ${updatedCount} existing rows. ${remaining > 0 ? `(${remaining} new left)` : ''} ${remainingToUpdate > 0 ? `(${remainingToUpdate} existing left to update)` : ''}` });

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
