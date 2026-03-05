const whois = require('whois-json');

async function test() {
    const domains = ['casino.com', 'bet365.com', '888casino.com'];
    for (const domain of domains) {
        console.log(`--- ${domain} ---`);
        try {
            const result = await whois(domain);
            console.log(JSON.stringify(result, null, 2));
        } catch (e) {
            console.log(`Error: ${e.message}`);
        }
    }
}

test();
