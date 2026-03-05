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

    const doc = new GoogleSpreadsheet(sheetId, serviceAccountAuth);
    await doc.loadInfo();

    const oldSheet = doc.sheetsByIndex[0];
    const oldTitle = oldSheet.title;
    console.log(`Current sheet: ${oldTitle} (ID: ${oldSheet.sheetId})`);

    console.log('Adding new temporary sheet...');
    const tempSheet = await doc.addSheet({ title: 'NewScannerData', headerValues: ['Domain', 'Timestamp', 'DateLive', 'Registrar', 'Registrant Name', 'Registrant Email'] });
    console.log('New sheet created with headers.');

    console.log(`Deleting old sheet "${oldTitle}"...`);
    await oldSheet.delete();

    console.log('Renaming new sheet to original title...');
    await tempSheet.updateProperties({ title: oldTitle });

    console.log('Successfully re-created the database sheet.');
}

run().catch(console.error);
