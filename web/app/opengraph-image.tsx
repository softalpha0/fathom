// The share image (Open Graph and X), drawn once at build time.
import { ImageResponse } from 'next/og';

export const alt = 'Fathom: trade on BNB Chain without showing your order. Bots see ciphertext, you see your order.';
export const size = { width: 1200, height: 630 };
export const contentType = 'image/png';

const card = (color: string) =>
  ({
    display: 'flex',
    flexDirection: 'column',
    flex: 1,
    padding: 32,
    borderRadius: 20,
    border: `2px solid ${color}`,
    background: '#121821',
    fontSize: 30,
  }) as const;

export default function Image() {
  return new ImageResponse(
    <div
      style={{
        width: '100%',
        height: '100%',
        display: 'flex',
        flexDirection: 'column',
        justifyContent: 'space-between',
        padding: 64,
        background: '#0b0f14',
        color: '#e6edf3',
      }}
    >
      <div style={{ display: 'flex', fontSize: 44 }}>
        Fath<span style={{ color: '#f0b90b' }}>o</span>m
      </div>
      <div style={{ display: 'flex', fontSize: 68, lineHeight: 1.15 }}>
        Trade on BNB Chain without showing your order.
      </div>
      <div style={{ display: 'flex', gap: 28 }}>
        <div style={card('#ff9f43')}>
          <div style={{ color: '#ff9f43' }}>What the public sees</div>
          <div style={{ marginTop: 12 }}>Size: ciphertext</div>
          <div>Limit: ciphertext</div>
        </div>
        <div style={card('#4cc9f0')}>
          <div style={{ color: '#4cc9f0' }}>What you see</div>
          <div style={{ marginTop: 12 }}>Your size, your limit,</div>
          <div>your fill</div>
        </div>
      </div>
      <div style={{ display: 'flex', fontSize: 26, color: '#8b98a8' }}>
        Encrypted with Zama FHE. BSC testnet, test tokens only.
      </div>
    </div>,
    size,
  );
}
