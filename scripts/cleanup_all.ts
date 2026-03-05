import { GoogleSpreadsheet } from 'google-spreadsheet';
import { JWT } from 'google-auth-library';
import fs from 'fs';
import path from 'path';

// Manual .env.local loader for standalone script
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
        const timeoutId = setTimeout(() => controller.abort(), 6000); // 6 second timeout

        // HEAD request is faster and doesn't download the whole page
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

async function run() {
    loadEnv();

    const serviceAccountEmail = process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL;
    const privateKey = process.env.GOOGLE_PRIVATE_KEY?.replace(/\\n/g, '\n');
    const sheetId = process.env.GOOGLE_SHEET_ID;

    if (!serviceAccountEmail || !privateKey || !sheetId) {
        console.error('Error: Required environment variables are missing.');
        return;
    }

    console.log('--- Database Cleanup Started ---');
    console.log('Connecting to Google Sheets...');

    const serviceAccountAuth = new JWT({
        email: serviceAccountEmail,
        key: privateKey,
        scopes: ['https://www.googleapis.com/auth/spreadsheets'],
    });

    const doc = new GoogleSpreadsheet(sheetId, serviceAccountAuth);
    await doc.loadInfo();
    const sheet = doc.sheetsByIndex[0];
    const rows = await sheet.getRows();

    console.log(`Found ${rows.length} total domains. Starting activity check...`);

    let deletedCount = 0;

    // Process in chunks of 10 for speed but to avoid overwhelming system
    const chunkSize = 10;
    for (let i = 0; i < rows.length; i += chunkSize) {
        const chunk = rows.slice(i, i + chunkSize);

        await Promise.all(chunk.map(async (row) => {
            const domain = row.get('Domain');
            if (!domain) return;

            process.stdout.write(`Checking: ${domain.padEnd(40)}\r`);
            const active = await isDomainActive(domain);

            if (!active) {
                try {
                    await row.delete();
                    deletedCount++;
                } catch (e) {
                    console.error(`\nFailed to delete row for ${domain}:`, e);
                }
            }
        }));
    }

    console.log(`\n\n--- Cleanup Finished ---`);
    console.log(`Summary:`);
    console.log(`- Total Checked: ${rows.length}`);
    console.log(`- Inactive Deleted: ${deletedCount}`);
    console.log(`- Active Remaining: ${rows.length - deletedCount}`);
}

run().catch(console.error);
