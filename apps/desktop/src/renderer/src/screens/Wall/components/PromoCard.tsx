import { useEffect, useState, type ReactNode } from 'react';
import { Icon, LinkButton, cn } from '@oide/ui';
import { oide } from '../../../lib/bridge';
import { navigate } from '../../../stores/router';
import { trackPromoClicked, type PromoId } from '../../../lib/telemetry';

/**
 * The Wall's in-house promo slot (bottom of the Artifacts aside). Not ads: only oIDE's own things.
 * The card rotates through `PROMOS` every 30 minutes, on wall-clock slots so every window and every
 * restart agree on which one shows. The dots below switch by hand until the next slot.
 */
export const PROMO_ROTATE_MS = 30 * 60_000;

/**
 * oIDE's Product Hunt page, as linked from the website's "Find us on Product Hunt" badge
 * (docs/site, docs/wiki/pages/docs-site.md). The host is on the external allow-list in main.
 */
export const PRODUCT_HUNT_URL = 'https://www.producthunt.com/products/oide?utm_source=oide-app&utm_medium=wall-promo&utm_campaign=oide';

interface Promo {
  id: PromoId;
  label: string;
  render: () => ReactNode;
}

const PROMOS: readonly Promo[] = [
  { id: 'marketplace', label: 'Marketplace', render: () => <MarketplacePromo /> },
  { id: 'product_hunt', label: 'Product Hunt', render: () => <ProductHuntPromo /> },
];

/** Which promo a wall-clock time shows: one slot per `PROMO_ROTATE_MS`, in queue order. */
export function promoIndexAt(now: number, count = PROMOS.length): number {
  if (count <= 0) return 0;
  return Math.floor(now / PROMO_ROTATE_MS) % count;
}

function slotAt(now: number): number {
  return Math.floor(now / PROMO_ROTATE_MS);
}

export function PromoCard() {
  const [slot, setSlot] = useState(() => slotAt(Date.now()));
  // A dot pick holds until the next slot starts.
  const [picked, setPicked] = useState<{ slot: number; index: number } | null>(null);

  useEffect(() => {
    const ms = (slot + 1) * PROMO_ROTATE_MS - Date.now();
    const t = setTimeout(() => setSlot(slotAt(Date.now())), Math.max(1000, ms));
    return () => clearTimeout(t);
  }, [slot]);

  const index = picked && picked.slot === slot ? picked.index : slot % PROMOS.length;
  const promo = PROMOS[index]!;

  return (
    <section aria-label="From oIDE" className="border border-line-2 rounded-lg p-3 bg-card flex flex-col gap-2">
      {promo.render()}
      {PROMOS.length > 1 && (
        <div className="flex items-center justify-center gap-1 -mb-1">
          {PROMOS.map((p, i) => (
            <button
              key={p.id}
              type="button"
              aria-label={`Show ${p.label}`}
              aria-pressed={i === index}
              title={p.label}
              onClick={() => setPicked({ slot, index: i })}
              className="w-5 h-4 p-0 flex items-center justify-center bg-transparent border-0 cursor-pointer group"
            >
              <span aria-hidden="true" className={cn('block w-1.5 h-1.5 rounded-full transition-colors', i === index ? 'bg-ink-2' : 'bg-line-3 group-hover:bg-ink-4')} />
            </button>
          ))}
        </div>
      )}
    </section>
  );
}

function MarketplacePromo() {
  return (
    <>
      <h3 className="m-0 flex items-center gap-2 text-[13px] font-semibold">
        <Icon name="marketplace" className="text-accent" />
        Marketplace
      </h3>
      <p className="m-0 text-[12px] text-ink-3 leading-normal">Extensions that give agents new tools: database inspectors, browser preview, deploy targets.</p>
      <LinkButton
        href="#marketplace"
        className="h-[30px]! w-full"
        onClick={(e) => {
          e.preventDefault();
          trackPromoClicked('marketplace');
          navigate('marketplace', {});
        }}
      >
        Browse extensions
      </LinkButton>
    </>
  );
}

function ProductHuntPromo() {
  return (
    <>
      <h3 className="m-0 flex items-center gap-2 text-[13px] font-semibold">
        <ProductHuntMark />
        Find us on Product Hunt
      </h3>
      <p className="m-0 text-[12px] text-ink-3 leading-normal">Like working with oIDE? An upvote or a review on Product Hunt helps other developers find it.</p>
      <a
        href={PRODUCT_HUNT_URL}
        aria-label="Find oIDE on Product Hunt (opens in your browser)"
        title="Opens in your browser"
        className="block self-center w-full max-w-[250px] rounded-[10px] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent hover:brightness-110"
        onClick={(e) => {
          e.preventDefault();
          trackPromoClicked('product_hunt');
          void oide.invoke('shell.openExternal', { url: PRODUCT_HUNT_URL }).catch(() => undefined);
        }}
      >
        <ProductHuntBadge />
      </a>
    </>
  );
}

/** Product Hunt's "P" in its circle, small, for the card title. */
function ProductHuntMark() {
  return (
    <svg aria-hidden="true" width="16" height="16" viewBox="0 0 31 31" className="shrink-0">
      <circle cx="15.5" cy="15.5" r="15.5" fill="#FF6154" />
      <path d={P_PATH} fill="#FFFFFF" />
    </svg>
  );
}

/**
 * Product Hunt's dark "Find us on" badge, the same one the website embeds, drawn inline: no request
 * to api.producthunt.com (the CSP allows none, and it would leak the user's IP), no vote count to go
 * stale. Source: docs/site/public/product-hunt-dark.svg.
 */
function ProductHuntBadge() {
  return (
    <svg aria-hidden="true" viewBox="0 0 250 54" className="block w-full h-auto">
      <rect x="0.5" y="0.5" width="249" height="53" rx="10" fill="#221D21" stroke="#3A3438" />
      <text x="53" y="20" fontFamily="Helvetica, Arial, sans-serif" fontSize="9" fontWeight="bold" fill="#EEF2FF">
        FIND US ON
      </text>
      <text x="52" y="40" fontFamily="Helvetica, Arial, sans-serif" fontSize="21" fontWeight="bold" fill="#EEF2FF">
        Product Hunt
      </text>
      <g transform="translate(11 12)">
        <circle cx="15.5" cy="15.5" r="15.5" fill="#FFFFFF" />
        <path d={P_PATH} fill="#221D21" />
      </g>
    </svg>
  );
}

const P_PATH =
  'M17.4329412,15.9558824 L17.4329412,15.9560115 L13.0929412,15.9560115 L13.0929412,11.3060115 L17.4329412,11.3060115 L17.4329412,11.3058824 C18.7018806,11.3058824 19.7305882,12.3468365 19.7305882,13.6308824 C19.7305882,14.9149282 18.7018806,15.9558824 17.4329412,15.9558824 M17.4329412,8.20588235 L17.4329412,8.20601152 L10.0294118,8.20588235 L10.0294118,23.7058824 L13.0929412,23.7058824 L13.0929412,19.0560115 L17.4329412,19.0560115 L17.4329412,19.0558824 C20.3938424,19.0558824 22.7941176,16.6270324 22.7941176,13.6308824 C22.7941176,10.6347324 20.3938424,8.20588235 17.4329412,8.20588235';
