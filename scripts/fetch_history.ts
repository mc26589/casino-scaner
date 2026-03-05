/**
 * This script fetches historical SSL certificates from crt.sh based on given keywords.
 * crt.sh provides a free PostgreSQL interface and a JSON API for querying historical CTL data.
 */
import fs from 'fs';
import path from 'path';

// Using a limited set of the most important keywords to avoid timing out the crt.sh database
const KEYWORDS = ['casino', 'poker', 'roulette', 'blackjack', 'baccarat', 'sportsbook', 'gambling', 'betting'];

interface DomainInfo {
    domain: string;
    live_date: string;
}

async function fetchHistoricalData() {
    console.log('Starting historical data fetch from crt.sh...');
    const results = new Map<string, string>(); // domain -> date
    const outPath = path.join(process.cwd(), 'historical_domains.json');

    for (const keyword of KEYWORDS) {
        console.log(`Fetching domains containing '${keyword}'...`);
        try {
            const url = `https://crt.sh/?q=%25${keyword}%25.%25&output=json`;
            const response = await fetch(url, {
                headers: { 'User-Agent': 'Mozilla/5.0' }
            });

            if (!response.ok) {
                console.error(`Failed to fetch for ${keyword}: ${response.status}`);
                continue;
            }

            const data = await response.json();
            let count = 0;
            for (const entry of data) {
                if (entry.name_value && entry.not_before) {
                    const domains = entry.name_value.split('\n');
                    for (let d of domains) {
                        d = d.replace('*.', '').toLowerCase();
                        // Only add if not seen or if this one is older/newer? 
                        // Usually we want the first time it was seen.
                        if (!results.has(d)) {
                            results.set(d, entry.not_before);
                            count++;
                        }
                    }
                }
            }
            console.log(`Added ${count} unique domains for '${keyword}'.`);

            await new Promise(resolve => setTimeout(resolve, 2000));
        } catch (error) {
            console.error(`Error fetching for keyword ${keyword}:`, error);
        }
    }

    const finalArray: DomainInfo[] = Array.from(results.entries()).map(([domain, live_date]) => ({
        domain,
        live_date
    }));
    fs.writeFileSync(outPath, JSON.stringify(finalArray, null, 2));
    console.log(`Finished. Saved ${finalArray.length} unique historical domains to ${outPath}`);
}

fetchHistoricalData();
