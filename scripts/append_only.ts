import { GoogleSpreadsheet } from 'google-spreadsheet';
import { JWT } from 'google-auth-library';
import fs from 'fs';
import path from 'path';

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

async function isDomainActive(domain: string): Promise<boolean> {
    try {
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 3000);

        await fetch(`http://${domain}`, {
            method: 'HEAD',
            signal: controller.signal,
            headers: { 'User-Agent': 'Mozilla/5.0' }
        });

        clearTimeout(timeoutId);
        return true;
    } catch (error) {
        return false;
    }
}

async function run() {
    loadEnv();
    const serviceAccountEmail = process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL;
    const privateKey = process.env.GOOGLE_PRIVATE_KEY?.replace(/\\n/g, '\n');
    const sheetId = process.env.GOOGLE_SHEET_ID;

    const serviceAccountAuth = new JWT({
        email: serviceAccountEmail,
        key: privateKey,
        scopes: ['https://www.googleapis.com/auth/spreadsheets'],
    });

    console.log('--- Direct Append Started (NO CLEARING) ---');
    const doc = new GoogleSpreadsheet(sheetId, serviceAccountAuth);
    await doc.loadInfo();

    // Check if we need to create a new sheet or just append to the existing one
    const sheet = doc.sheetsByIndex[0];

    try {
        await sheet.setHeaderRow(['Domain', 'Timestamp', 'DateLive', 'Registrar', 'Registrant Name', 'Registrant Email']);
        console.log('Headers set successfully.');
    } catch (e) {
        console.log('Could not set headers, they might already be set.');
    }

    const historicalFile = path.join(process.cwd(), 'historical_domains.json');
    const data = JSON.parse(fs.readFileSync(historicalFile, 'utf8'));

    const cutoffDate = new Date();
    cutoffDate.setDate(cutoffDate.getDate() - 90);

    const filtered = data.filter((item: any) => new Date(item.live_date) >= cutoffDate);
    console.log(`Checking ${filtered.length} domains...`);

    const activeResults = await Promise.all(
        filtered.map(async (item: any) => {
            const active = await isDomainActive(item.domain);
            return active ? item : null;
        })
    );

    const activeDomains = activeResults.filter(Boolean);
    console.log(`${activeDomains.length} active domains found.`);

    const rowsToAdd = activeDomains.map((item: any) => ({
        Domain: item.domain,
        Timestamp: `[Fast Import] ${new Date().toLocaleString()}`,
        DateLive: item.live_date.split(' ')[0],
        Registrar: 'N/A (Historical)',
        'Registrant Name': 'N/A (Historical)',
        'Registrant Email': 'N/A (Historical)'
    }));

    if (rowsToAdd.length > 0) {
        console.log('Appending data...');
        try {
            await sheet.addRows(rowsToAdd);
            console.log(`Added ${rowsToAdd.length} rows successfully.`);
        } catch (e) {
            console.log('Error adding data:', e);
        }
    }

    console.log(`--- Process Completed ---`);
}

run().catch(console.error);
