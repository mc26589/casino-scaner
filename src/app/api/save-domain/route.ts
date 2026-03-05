import { NextResponse } from 'next/server';
import { GoogleSpreadsheet } from 'google-spreadsheet';
import { JWT } from 'google-auth-library';
// @ts-ignore
import whois from 'whois-json';

async function getWhoisData(domain: string) {
  try {
    const data = await whois(domain);

    // Find any key that contains 'email' (case insensitive)
    const allKeys = Object.keys(data);
    const emailKey = allKeys.find(k => k.toLowerCase().includes('email'));
    const emailValue = emailKey ? data[emailKey] : '';

    return {
      registrar: data.registrar || data.registrarName || data.registrarUrl || 'N/A',
      registrantName: data.registrantName || data.registrant || data.adminName || 'N/A',
      registrantEmail: data.registrantEmail || data.registrantEmailAddress || emailValue || 'N/A'
    };
  } catch (error) {
    console.error(`WHOIS error for ${domain}:`, error);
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
    const body = await request.json();
    const { domain, timestamp, liveDate } = body;

    if (!domain || !timestamp) {
      return NextResponse.json(
        { error: 'Missing domain or timestamp' },
        { status: 400 }
      );
    }

    const serviceAccountEmail = process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL;
    const privateKey = process.env.GOOGLE_PRIVATE_KEY?.replace(/\\n/g, '\n');
    const sheetId = process.env.GOOGLE_SHEET_ID;

    if (!serviceAccountEmail || !privateKey || !sheetId) {
      console.error('Missing Google Sheets credentials in environment variables.');
      return NextResponse.json(
        { error: 'Server configuration error' },
        { status: 500 }
      );
    }

    // Initialize auth
    const serviceAccountAuth = new JWT({
      email: serviceAccountEmail,
      key: privateKey,
      scopes: [
        'https://www.googleapis.com/auth/spreadsheets',
      ],
    });

    const doc = new GoogleSpreadsheet(sheetId, serviceAccountAuth);
    await doc.loadInfo();

    const sheet = doc.sheetsByIndex[0];

    // Ensure headers exist with WHOIS columns
    try {
      await sheet.setHeaderRow(['Domain', 'Timestamp', 'DateLive', 'Registrar', 'Registrant Name', 'Registrant Email']);
    } catch (e) { }

    const rows = await sheet.getRows();
    const existingDomains = new Set(rows.map(row => row.get('Domain')));

    if (existingDomains.has(domain)) {
      return NextResponse.json({ success: true, message: 'Domain already exists in sheet, skipping' }, { status: 200 });
    }

    // Mandatory Activity Check
    const active = await isDomainActive(domain);
    if (!active) {
      return NextResponse.json({ success: false, message: 'Domain is inactive, skipping' }, { status: 200 });
    }

    // Perform WHOIS lookup
    const whoisInfo = await getWhoisData(domain);

    // Append the row
    await sheet.addRow({
      Domain: domain,
      Timestamp: timestamp,
      DateLive: liveDate || timestamp.split('T')[0] || new Date().toISOString().split('T')[0],
      Registrar: whoisInfo.registrar,
      'Registrant Name': whoisInfo.registrantName,
      'Registrant Email': whoisInfo.registrantEmail
    });

    return NextResponse.json({ success: true, message: 'Domain saved with WHOIS info successfully' }, { status: 200 });

  } catch (error) {
    console.error('Error saving to Google Sheets:', error);
    return NextResponse.json(
      { error: 'Failed to save to Google Sheets' },
      { status: 500 }
    );
  }
}
