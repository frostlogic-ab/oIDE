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

/**
 * oIDE's Discord community invite. Only this exact invite is on the external allow-list in main
 * (discord.gg serves everyone's invites, not only ours).
 */
export const DISCORD_INVITE_URL = 'https://discord.gg/CNJC7vt9K5';

interface Promo {
  id: PromoId;
  label: string;
  render: () => ReactNode;
}

const PROMOS: readonly Promo[] = [
  { id: 'marketplace', label: 'Marketplace', render: () => <MarketplacePromo /> },
  { id: 'product_hunt', label: 'Product Hunt', render: () => <ProductHuntPromo /> },
  { id: 'discord', label: 'Discord', render: () => <DiscordPromo /> },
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

function DiscordPromo() {
  return (
    <>
      <h3 className="m-0 flex items-center gap-2 text-[13px] font-semibold">
        <DiscordMark className="w-4 h-4 text-[#5865F2]" />
        Join our Discord
      </h3>
      <p className="m-0 text-[12px] text-ink-3 leading-normal">Swap workflows with other oIDE users, ask questions and tell us what to build next.</p>
      <a
        href={DISCORD_INVITE_URL}
        aria-label="Join the oIDE Discord community (opens in your browser)"
        title="Opens in your browser"
        className="h-[30px] w-full flex items-center justify-center gap-2 rounded-md bg-[#5865F2] text-white text-[12.5px] font-medium no-underline hover:bg-[#4752C4] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
        onClick={(e) => {
          e.preventDefault();
          trackPromoClicked('discord');
          void oide.invoke('shell.openExternal', { url: DISCORD_INVITE_URL }).catch(() => undefined);
        }}
      >
        <DiscordMark className="w-4 h-4" />
        Join the community
      </a>
    </>
  );
}

/** Discord's logo mark, drawn inline in `currentColor` (no request to Discord). */
function DiscordMark({ className }: { className?: string }) {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" fill="currentColor" className={cn('shrink-0', className)}>
      <path d={DISCORD_PATH} />
    </svg>
  );
}

const DISCORD_PATH =
  'M20.317 4.3698a19.7913 19.7913 0 00-4.8851-1.5152.0741.0741 0 00-.0785.0371c-.211.3753-.4447.8648-.6083 1.2495-1.8447-.2762-3.68-.2762-5.4868 0-.1636-.3933-.4058-.8742-.6177-1.2495a.077.077 0 00-.0785-.037 19.7363 19.7363 0 00-4.8852 1.515.0699.0699 0 00-.0321.0277C.5334 9.0458-.319 13.5799.0992 18.0578a.0824.0824 0 00.0312.0561c2.0528 1.5076 4.0413 2.4228 5.9929 3.0294a.0777.0777 0 00.0842-.0276c.4616-.6304.8731-1.2952 1.226-1.9942a.076.076 0 00-.0416-.1057c-.6528-.2476-1.2743-.5495-1.8722-.8923a.077.077 0 01-.0076-.1277c.1258-.0943.2517-.1923.3718-.2914a.0743.0743 0 01.0776-.0105c3.9278 1.7933 8.18 1.7933 12.0614 0a.0739.0739 0 01.0785.0095c.1202.099.246.1981.3728.2924a.077.077 0 01-.0066.1276 12.2986 12.2986 0 01-1.873.8914.0766.0766 0 00-.0407.1067c.3604.698.7719 1.3628 1.225 1.9932a.076.076 0 00.0842.0286c1.961-.6067 3.9495-1.5219 6.0023-3.0294a.077.077 0 00.0313-.0552c.5004-5.177-.8382-9.6739-3.5485-13.6604a.061.061 0 00-.0312-.0286zM8.02 15.3312c-1.1825 0-2.1569-1.0857-2.1569-2.419 0-1.3332.9555-2.4189 2.157-2.4189 1.2108 0 2.1757 1.0952 2.1568 2.419 0 1.3332-.9555 2.4189-2.1569 2.4189zm7.9748 0c-1.1825 0-2.1569-1.0857-2.1569-2.419 0-1.3332.9554-2.4189 2.1569-2.4189 1.2108 0 2.1757 1.0952 2.1568 2.419 0 1.3332-.946 2.4189-2.1568 2.4189Z';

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
