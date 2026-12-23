// The share image (Open Graph and X), drawn once at build time.
import { ImageResponse } from 'next/og';

export const alt = 'Fathom: trade on BNB Chain without showing your order. Bots see ciphertext, you see your order.';
export const size = { width: 1200, height: 630 };
export const contentType = 'image/png';

const ink = '#14130f';
const line = '#d9d2c6';
const muted = '#6a6256';

/** The site's sign for an encrypted value: a checkered block. */
const Blocks = () => (
  <div style={{ display: 'flex', flexDirection: 'column', background: '#ebe6dc' }}>
    {[0, 1, 2, 3].map((y) => (
      <div key={y} style={{ display: 'flex' }}>
        {Array.from({ length: 36 }, (_, x) => (
          <div key={x} style={{ width: 8, height: 8, background: (x + y) % 2 ? 'transparent' : ink }} />
        ))}
      </div>
    ))}
  </div>
);
const row = { display: 'flex', alignItems: 'center', justifyContent: 'space-between', height: 46 } as const;
const card = { display: 'flex', flexDirection: 'column', flex: 1, padding: '24px 32px', fontSize: 30 } as const;

export default function Image() {
  return new ImageResponse(
    <div
      style={{
        width: '100%',
        height: '100%',
        display: 'flex',
        flexDirection: 'column',
        justifyContent: 'space-between',
        padding: 60,
        background: '#fcfbf8',
        color: ink,
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', fontSize: 42 }}>
        <svg width="46" height="46" viewBox="0 0 64 64" style={{ marginRight: 16 }}>
          <circle cx="32" cy="32" r="26" fill="none" stroke={ink} strokeWidth="9" />
          <rect x="4" y="27" width="56" height="10" fill="#f0b90b" />
        </svg>
        Fathom
      </div>
      <div style={{ display: 'flex', fontSize: 74, lineHeight: 1.08, letterSpacing: -3 }}>
        Trade on BNB Chain without showing your order.
      </div>
      <div style={{ display: 'flex', border: `2px solid ${line}` }}>
        <div style={{ ...card, borderRight: `2px solid ${line}` }}>
          <div style={{ color: '#a8400a', marginBottom: 8 }}>What the public sees</div>
          <div style={row}>
            Size <Blocks />
          </div>
          <div style={row}>
            Limit <Blocks />
          </div>
        </div>
        <div style={card}>
          <div style={{ color: '#0b6472', marginBottom: 8 }}>What you see</div>
          <div style={row}>Your size, your limit,</div>
          <div style={row}>your fill</div>
        </div>
      </div>
      <div style={{ display: 'flex', fontSize: 26, color: muted }}>
        Encrypted with Zama FHE. BSC testnet, test tokens only.
      </div>
    </div>,
    size,
  );
}
