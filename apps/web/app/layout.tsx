import './globals.css';
import type { ReactNode } from 'react';

export const metadata = { title: 'RAX – Resource Augmentation', description: 'CRM, sourcing, HRMS and accounting for IT staff augmentation' };

export default function RootLayout({ children }: { children: ReactNode }) {
  return <html lang="en"><body>{children}</body></html>;
}
