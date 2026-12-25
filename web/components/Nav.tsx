'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';

import { REPO_URL } from '@/lib/config';

const pages = [
  ['/', 'Home'],
  ['/trade', 'Trade'],
  ['/meme', 'Meme'],
  ['/auditor', 'Auditor'],
] as const;

export function Nav() {
  const path = usePathname();
  return (
    <nav aria-label="Main">
      {pages.map(([href, name]) => (
        <Link key={href} href={href} aria-current={path === href ? 'page' : undefined}>
          {name}
        </Link>
      ))}
      <a href={REPO_URL}>Code</a>
    </nav>
  );
}
