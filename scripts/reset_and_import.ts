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
        const timeoutId = setTimeout(() => controller.abort(), 6000);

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

function loadEnv() {
    const envPath = path.join(process.cwd(), '.env.local');
    if (fs.existsSync(envPath)) {
        const env = fs.readFileSync(envPath, 'utf8');
        env.split('\n').forEach(line => {
            const [key, ...value] = line.split('=');
            if (key && value) {
                process.env[key.trim()] = value.join('=').trim().replace(/^['"]|['"]$/g, '');
            }
        });
    }
}

async function run() {
    loadEnv();

    const serviceAccountEmail = process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL;
    const privateKey = process.env.GOOGLE_PRIVATE_KEY?.replace(/\\n/g, '\n');
    const sheetId = process.env.GOOGLE_SHEET_ID;

    if (!serviceAccountEmail || !privateKey || !sheetId) {
        console.error('Error: Required environment variables are missing.');
        return;
    }

    console.log('--- Database Reset & 3-Month Import Started ---');

    const serviceAccountAuth = new JWT({
        email: serviceAccountEmail,
        key: privateKey,
        scopes: ['https://www.googleapis.com/auth/spreadsheets'],
    });

    const doc = new GoogleSpreadsheet(sheetId, serviceAccountAuth);
    await doc.loadInfo();
    const sheet = doc.sheetsByIndex[0];

    console.log('Clearing existing data (Robust Mode)...');
    try {
        // Instead of clear(), we'll just set the header row and then we'll delete subsequent rows if they exist.
        // Actually, if we just setHeaderRow, it might overwrite the first row.
        // Let's try to get all rows first.
        const rows = await sheet.getRows();
        console.log(`Deleting ${rows.length} rows...`);
        // We delete from bottom to top to preserve indices, or just delete in batches
        for (let i = rows.length - 1; i >= 0; i--) {
            await rows[i].delete();
            if (i % 50 === 0) process.stdout.write(`Deleted ${rows.length - i}/${rows.length} rows...\r`);
        }
        await sheet.setHeaderRow(['Domain', 'Timestamp', 'DateLive', 'Registrar', 'Registrant Name', 'Registrant Email']);
    } catch (e) {
        console.log('Warning during clear, attempting to proceed:', e);
    }

    const historicalFile = path.join(process.cwd(), 'historical_domains.json');
    if (!fs.existsSync(historicalFile)) {
        console.error('Historical data file not found.');
        return;
    }

    const data = JSON.parse(fs.readFileSync(historicalFile, 'utf8'));
    console.log(`Loaded ${data.length} historical domains.`);

    const cutoffDate = new Date();
    cutoffDate.setDate(cutoffDate.getDate() - 90);
    console.log(`Cutoff date: ${cutoffDate.toISOString().split('T')[0]}`);

    const filtered = data.filter((item: any) => {
        const itemDate = new Date(item.live_date);
        return itemDate >= cutoffDate;
    });

    console.log(`Filtered down to ${filtered.length} domains from the last 3 months.`);
    console.log('Starting activity checks and WHOIS lookups...');

    let addedCount = 0;
    const batchSize = 10;

    for (let i = 0; i < filtered.length; i += batchSize) {
        const chunk = filtered.slice(i, i + batchSize);
        const toAdd = [];

        process.stdout.write(`Progress: ${i}/${filtered.length} domains processed...\r`);

        for (const item of chunk) {
            const active = await isDomainActive(item.domain);
            if (active) {
                const whoisInfo = await getWhoisData(item.domain);
                toAdd.push({
                    Domain: item.domain,
                    Timestamp: `[Legacy Refresh] ${new Date().toLocaleString()}`,
                    DateLive: item.live_date.split(' ')[0],
                    Registrar: whoisInfo.registrar,
                    'Registrant Name': whoisInfo.registrantName,
                    'Registrant Email': whoisInfo.registrantEmail
                });
                await new Promise(r => setTimeout(r, 400));
            }
        }

        if (toAdd.length > 0) {
            try {
                await sheet.addRows(toAdd);
                addedCount += toAdd.length;
            } catch (e) {
                console.error('\nError adding rows:', e);
            }
        }
    }

    console.log(`\n\n--- Process Completed ---`);
    console.log(`Summary:`);
    console.log(`- Data older than 3 months discarded.`);
    console.log(`- Checked for activity.`);
    console.log(`- Freshly added to Sheet: ${addedCount}`);
}

run().catch(console.error);
