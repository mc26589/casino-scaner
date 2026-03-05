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

export async function POST(request: Request) {
    try {
        const historicalFile = path.join(process.cwd(), 'historical_domains.json');
        if (!fs.existsSync(historicalFile)) {
            return NextResponse.json({ error: 'Did not find historical data. Run the fetch script first.' }, { status: 400 });
        }

        const data = JSON.parse(fs.readFileSync(historicalFile, 'utf8'));
        if (!Array.isArray(data) || data.length === 0) {
            return NextResponse.json({ message: 'No domains to sync.' }, { status: 200 });
        }

        const serviceAccountEmail = process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL;
        const privateKey = process.env.GOOGLE_PRIVATE_KEY?.replace(/\\n/g, '\n');
        const sheetId = process.env.GOOGLE_SHEET_ID;

        if (!serviceAccountEmail || !privateKey || !sheetId) {
            return NextResponse.json({ error: 'Server configuration error' }, { status: 500 });
        }

        const serviceAccountAuth = new JWT({
            email: serviceAccountEmail,
            key: privateKey,
            scopes: ['https://www.googleapis.com/auth/spreadsheets'],
        });

        const doc = new GoogleSpreadsheet(sheetId, serviceAccountAuth);
        await doc.loadInfo();
        const sheet = doc.sheetsByIndex[0];

        try {
            await sheet.setHeaderRow(['Domain', 'Timestamp', 'DateLive', 'Registrar', 'Registrant Name', 'Registrant Email']);
        } catch (e) { }

        const rows = await sheet.getRows();
        const existingDomains = new Set(rows.map(row => row.get('Domain')));

        // Find the latest DateLive in the sheet - no longer strictly blocking old syncs, but good to have
        let latestDate = new Date(0);
        rows.forEach(row => {
            const rowDateStr = row.get('DateLive');
            if (rowDateStr) {
                const rowDate = new Date(rowDateStr);
                if (rowDate > latestDate) latestDate = rowDate;
            }
        });

        let newAddedCount = 0;

        const cutoffDate = new Date();
        cutoffDate.setDate(cutoffDate.getDate() - 180); // 6 months

        const STRICT_REGEX = /casino|poker|roulette|blackjack|baccarat|sportsbook|gamble|gambling|betting|1xbet|(?:^|[-.0-9])(bet|bets|slot|slots|win|wins|winner|spin|spins|vegas|crypto)(?:$|[-.0-9])/i;

        // Filter to only new domains from the last 6 months that match strict criteria
        const missingDomains = data.filter((item: any) => {
            const isNew = !existingDomains.has(item.domain);
            const itemDate = new Date(item.live_date);
            const isWithin6Months = itemDate >= cutoffDate;
            const matchesStrict = STRICT_REGEX.test(item.domain);

            return isNew && isWithin6Months && matchesStrict;
        });

        // Sort by date descending to get the freshest missing ones first
        missingDomains.sort((a: any, b: any) => new Date(b.live_date).getTime() - new Date(a.live_date).getTime());

        // Process in batches of 50 to avoid timeout
        const batch = missingDomains.slice(0, 50);

        const toAdd = [];
        for (const item of batch) {
            // First check if active
            const active = await isDomainActive(item.domain);
            if (!active) continue;

            const whoisInfo = await getWhoisData(item.domain);
            toAdd.push({
                Domain: item.domain,
                Timestamp: `[Incremental Sync] ${new Date().toLocaleString()}`,
                DateLive: item.live_date.split(' ')[0],
                Registrar: whoisInfo.registrar,
                'Registrant Name': whoisInfo.registrantName,
                'Registrant Email': whoisInfo.registrantEmail
            });
            // Small sleep to be nice
            await new Promise(r => setTimeout(r, 400));
        }

        if (toAdd.length > 0) {
            await sheet.addRows(toAdd);
            newAddedCount = toAdd.length;
        }

        return NextResponse.json({
            success: true,
            message: `Incremental sync complete: ${newAddedCount} active domains added. ${missingDomains.length - batch.length} remaining in queue.`
        }, { status: 200 });

    } catch (error) {
        console.error('Error syncing history:', error);
        return NextResponse.json(
            { error: 'Failed to sync historical domains' },
            { status: 500 }
        );
    }
}
