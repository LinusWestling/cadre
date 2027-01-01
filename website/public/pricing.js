// What Cadre Connect costs. This is the only place on the website with a price.
// NOT SET: while a currency has no monthly and annual price, its visitors see no pricing at all.
// Enter the prices of the RevenueCat web offering (apps/connect/DEPLOYMENT.md), for example { monthly: 1, annual: 10 }.
export const prices = {
  USD: { monthly: null, annual: null },
  EUR: { monthly: null, annual: null },
  SEK: { monthly: null, annual: null },
};

const euro = 'AT BE BG CY DE EE ES FI FR GR HR IE IT LT LU LV MT NL PT SI SK'.split(' ');

/** The same choice as the checkout (`checkoutCurrency` in the app). */
export function currencyOf(locale) {
  try {
    const { region } = new Intl.Locale(locale).maximize();
    return region === 'SE' ? 'SEK' : euro.includes(region) ? 'EUR' : 'USD';
  } catch {
    return 'USD';
  }
}

/** The texts of the section, or null while there is no price. */
export function priceTexts(locale, table = prices) {
  const currency = currencyOf(locale);
  const { monthly, annual } = table[currency];
  if (!(monthly > 0 && annual > 0)) return null;
  const money = new Intl.NumberFormat(locale, {
    style: 'currency',
    currency,
    trailingZeroDisplay: 'stripIfInteger',
  });
  return { monthly: money.format(monthly), annual: money.format(annual) };
}

if (typeof document !== 'undefined') {
  const texts = priceTexts(navigator.language);
  if (texts) {
    for (const [name, text] of Object.entries(texts))
      document.querySelector(`[data-price="${name}"]`).textContent = text;
    for (const part of document.querySelectorAll('[data-pricing]')) part.hidden = false;
  }
}
