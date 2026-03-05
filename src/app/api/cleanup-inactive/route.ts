import { NextResponse } from 'next/server';
import { GoogleSpreadsheet } from 'google-spreadsheet';
import { JWT } from 'google-auth-library';

async function isDomainActive(domain: string): Promise<boolean> {
    try {
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 5000); // 5 second timeout

        const response = await fetch(`http://${domain}`, {
            method: 'HEAD',
            mode: 'no-cors',
            signal: controller.signal,
            headers: {
                'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/91.0.4472.124 Safari/537.36'
            }
        });

        clearTimeout(timeoutId);
        return true; // If we got any response (even 404/500), the server is at least responding
    } catch (error) {
        // If abort or connection error
        return false;
    }
}

export async function POST(request: Request) {
    try {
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
        const rows = await sheet.getRows();

        // To avoid timeout, we process a batch of 30 domains at a time
        // We look for rows that haven't been "checked" or just start from the top?
        // Let's just process the FIRST 30 rows that are found to be inactive and delete them
        // or just process a slice and return.

        // Actually, let's process 20 domains to be safe with timeouts
        const batchSize = 20;
        const domainsToCheck = rows.slice(0, batchSize);

        let deletedCount = 0;
        let checkedCount = 0;

        for (const row of domainsToCheck) {
            const domain = row.get('Domain');
            if (!domain) continue;

            checkedCount++;
            const active = await isDomainActive(domain);

            if (!active) {
                await row.delete();
                deletedCount++;
            }
        }

        return NextResponse.json({
            success: true,
            message: `Checked ${checkedCount} domains. Deleted ${deletedCount} inactive ones.`,
            remaining: rows.length - checkedCount
        }, { status: 200 });

    } catch (error) {
        console.error('Error cleaning up domains:', error);
        return NextResponse.json(
            { error: 'Failed to cleanup inactive domains' },
            { status: 500 }
        );
    }
}
