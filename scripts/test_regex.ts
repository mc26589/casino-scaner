const CASINO_REGEX = /casino|poker|gambl(e|ing)|baccarat|roulette|blackjack|sportsbook|betting|(^|[-.])(bet|win|spin|slots?)($|[-.]|[0-9]+)/i;

const tests = [
  "playcasino24.com", // true
  "mybet.com", // false? Wait, "mybet.com" => "(^|[-.])bet" matches if there's a dot. Ah, "mybet" -> preceded by "y", so not start or dot/hyphen.
  "bet365.com", // true
  "alphabet.com", // false
  "better-homes.com", // false
  "win.com", // true
  "windows.com", // false
  "free-spins.net", // true
  "spindle.com", // false
  "slot-machine.com", // true
  "sloth.com", // false
  "pokerstars.com", // true
  "veterinary.com", // false
  "ibet.com", // false (because i is a letter) => We might want to allow this.
  "1xbet.com", // false (because 1x is letter/number) 
  "vegas.com" // false
];

tests.forEach(t => {
  console.log(`${t}: ${CASINO_REGEX.test(t)}`);
});
