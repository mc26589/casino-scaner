import { NextResponse } from 'next/server';
import { GoogleSpreadsheet } from 'google-spreadsheet';
import { JWT } from 'google-auth-library';

export async function GET() {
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

        // Fetch all rows
        const rows = await sheet.getRows();

        // Map rows to clean data objects
        const data = rows.map(row => ({
            domain: row.get('Domain'),
            timestamp: row.get('Timestamp'),
            dateLive: row.get('DateLive'),
            registrar: row.get('Registrar') || 'N/A',
            registrantName: row.get('Registrant Name') || 'N/A',
            registrantEmail: row.get('Registrant Email') || 'N/A',
            platform: row.get('Platform') || '',
            license: row.get('License') || '',
            providers: row.get('Providers') || '',
            affiliateLink: row.get('Affiliate Link') || ''
        }));

        // Return descending by timestamp (newest first) 
        // We attempt a simple sort if timestamp is a standard string
        const sortedData = data.sort((a, b) => {
            return new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime();
        });

        return NextResponse.json({ success: true, domains: sortedData }, { status: 200 });

    } catch (error) {
        console.error('Error fetching domains from Google Sheets:', error);
        return NextResponse.json(
            { error: 'Failed to fetch domains' },
            { status: 500 }
        );
    }
}
