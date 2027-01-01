import { ShieldAlert } from 'lucide-react';

export function SiteDataBlocked() {
  return (
    <main className="min-h-full bg-bg-primary px-screen-x py-16 grid place-content-center text-center">
      <div className="mx-auto w-20 h-20 rounded-full bg-accent-primary/10 grid place-items-center mb-4">
        <ShieldAlert className="text-accent-primary" size={32} />
      </div>
      <h1 className="font-display text-[24px] mb-2">
        Your browser is blocking this site's data
      </h1>
      <div className="max-w-[420px] mx-auto space-y-3 text-[15px]">
        <p>
          Card Stitcher keeps your cards in this browser, not on a server, so it
          needs that data to work.
        </p>
        <p>
          Allow cookies and site data for this site in your browser's settings, then
          reload this page.
        </p>
      </div>
    </main>
  );
}
