import { short } from '@/lib/config';

/**
 * The checkered block means one thing on this site: this value is encrypted on chain. Use it only where the chain
 * really holds ciphertext, and pass the real handle when we have it: short next to the block, in full when opened.
 */
export function Cipher({ handle, note }: { handle?: string; note?: string }) {
  return (
    <div className="cipher">
      <span className="blocks" role="img" aria-label="encrypted" />
      {handle && (
        <details>
          <summary>
            {short(handle)}
            <span className="sr"> (ciphertext handle, open to show all of it)</span>
          </summary>
          <code>{handle}</code>
        </details>
      )}
      {note && <small>{note}</small>}
    </div>
  );
}
