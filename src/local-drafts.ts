import { plain, redact, type Gig, type GigDraft, type Profile, type PublicProfile, type Result } from "./domain.ts";

const clean = (text: string) => redact(plain(text)).replace(/\[(?:email|phone|link)\]/gi, "").trim();

function words(text: string, max: number) {
  if (text.length <= max) return text;
  return text.slice(0, max + 1).replace(/\s+\S*$/, "").trim();
}

export function localAbout(profile: Profile, observed?: PublicProfile) {
  const confirmed = [...new Map(profile.skills.map((skill, index) => [clean(skill).toLowerCase(),
    { name: clean(skill), id: `skill-${index + 1}` }])).values()].filter(({ name }) => name).slice(0, 6);
  if (!confirmed.length) return;
  const names = confirmed.map(({ name }) => name);
  const has = (pattern: RegExp) => names.some((skill) => pattern.test(skill));
  const services = [
    ...(has(/\bmern\b/i) ? ["full-stack MERN web applications"] : has(/\breact\b/i) ? ["React interfaces"] : []),
    ...(has(/\bthree\.js\b|\b3d web/i) ? ["interactive 3D sites"] : []),
    ...(has(/\bai automation\b|\bn8n\b/i) ? ["AI automation workflows"] : []),
  ];
  const format = new Intl.ListFormat("en", { style: "long", type: "conjunction" });
  const introduction = services.length ? `I build ${format.format(services)}.` : `My technical focus is ${format.format(names)}.`;
  const stack = services.length ? ` My skills include ${format.format(names)}.` : "";
  const closing = "\n\nTell me what you want to build, who will use it, and what you already have. We can agree on the scope and deliverables before work begins.";
  const about = introduction + (introduction.length + stack.length + closing.length <= 600 ? stack : "") + closing;
  return { about, skills: names, portfolio: [],
    evidence: [...confirmed.map(({ id }) => id), ...(observed?.about ? ["public-profile"] : [])],
    rationale: ["Leads with confirmed skills and asks the buyer for the scope before making commitments."],
  };
}

const listingPositioning = [
  { label: "MERN website or web application", title: "build a MERN website or web application", tags: ["mern stack", "web application", "react", "mongodb"],
    supported: (text: string) => /\bmern\b/i.test(text) && /\bwebsites?\b|\bweb app/i.test(text),
    ask: "Share the pages you need and the features each page should support." },
  { label: "MERN dashboard or admin panel", title: "build a MERN dashboard or admin panel", tags: ["mern stack", "dashboard", "admin panel", "react"],
    supported: (text: string) => /\bmern\b/i.test(text) && /\bdashboards?\b|\badmin panels?\b/i.test(text),
    ask: "Share the data the dashboard will show and what each user needs to see or edit." },
  { label: "React front end", title: "build a React front end", tags: ["react", "frontend"],
    supported: (text: string) => /\breact\b/i.test(text) && /front.end|user interface|responsive ui/i.test(text),
    ask: "Share the designs, pages, and any APIs the interface needs to use." },
  { label: "REST API", title: "build a REST API", tags: ["rest api", "backend"],
    supported: (text: string) => /\brest api\b/i.test(text),
    ask: "Share the resources, endpoints, and data the API needs to handle." },
  { label: "Three.js website", title: "build an interactive Three.js website", tags: ["three.js", "3d website"],
    supported: (text: string) => /\bthree\.js\b/i.test(text) && /\bwebsites?\b|\bweb app/i.test(text),
    ask: "Share your reference, assets, and how you want visitors to interact with the scene." },
];

export function localGigEdit(gig: Gig, usedTitles: Set<string>) {
  const scope = [gig.title, gig.description, ...(gig.packages?.map(({ description }) => description) ?? [])].join(" ");
  const options = listingPositioning.filter(({ supported }) => supported(scope));
  const named = options.find(({ supported, title }) => supported(gig.title) && !usedTitles.has(`I will ${title}`));
  const selected = named ?? options.find(({ title }) => !usedTitles.has(`I will ${title}`)) ?? options[0];
  const currentTitle = clean(gig.title).replace(/^i will\s+/i, "");
  const title = selected ? `I will ${selected.title}` : words(`I will ${currentTitle}`, 80);
  const existing = words(clean(gig.description), 950);
  if (!currentTitle || title.length <= "I will ".length || (!selected && !existing)) return;
  if (selected) usedTitles.add(title);
  const packages = gig.packages?.map((item) => `${item.tier} · ${item.currency} ${item.price} · ${clean(item.description)}`) ?? [];
  const brief = selected?.ask ?? "Share your requirements and existing assets so we can confirm the scope before you order.";
  return { title, description: selected ? `I can help build your ${selected.label}. ${brief}\n\nWe’ll agree on the scope and deliverables before work begins.`
    : `${existing}\n\n${brief}`, tags: selected?.tags ?? [], packageChanges: packages,
    rationale: selected ? `Focuses the listing on ${selected.label}, a service described in this gig. Published package prices are preserved in the notes.`
      : "Keeps the existing service and description and makes the buyer’s next step clear." };
}

export function localDashboardOffer(focus: string, profile: Profile, current: Gig[], market: Result["comparisons"]): GigDraft | undefined {
  const skillIndex = profile.skills.findIndex((skill) => /^mern(?: stack)?$/i.test(skill.trim()));
  if (skillIndex < 0 || !/\bmern\b|\bdashboards?\b/i.test(focus) ||
    current.some((gig) => /\bdashboards?\b/i.test(gig.title) && /\badd(?:-on)?\b|\bexisting\b/i.test(gig.title))) return;
  const supportsDashboard = ({ title, description }: Pick<Gig, "title" | "description">) => {
    const text = `${title} ${description}`;
    return /\bmern\b/i.test(text) && /\bdashboards?\b|\badmin panels?\b/i.test(text);
  };
  const ownIndex = current.slice(0, 12).findIndex(supportsDashboard);
  if (ownIndex < 0) return;
  const tiers = ["Basic", "Standard", "Premium"] as const;
  for (const [index, offer] of (market ?? []).entries()) {
    if (!supportsDashboard({ title: offer.title, description: offer.observation })) continue;
    const prices = tiers.map((tier) => offer.packages?.find((item) => item.currency === "USD" && item.tier.toLowerCase() === tier.toLowerCase())?.price);
    const [basic, standard, premium] = prices;
    if (basic === undefined || standard === undefined || premium === undefined || !prices.every(Number.isInteger) ||
      basic < 5 || premium > 50_000 || basic >= standard || standard >= premium) continue;
    return {
      title: "I will add a reporting dashboard to your existing MERN app", category: "Programming & Tech", subcategory: "Web Applications",
      tags: ["mern stack", "reporting dashboard", "react", "mongodb"],
      description: "Already have a MERN app but need a clearer view of its data? I’ll add a scoped reporting dashboard using your existing data and sign-in. Share your current app, the figures you need, and who should access them so we can agree on the scope before you order.",
      packages: [
        { name: "Basic", usd: basic, days: 4, revisions: 1, deliverables: ["One reporting screen with one table using one existing data source."] },
        { name: "Standard", usd: standard, days: 7, revisions: 2, deliverables: ["Up to two reporting screens with filters and one chart using existing data."] },
        { name: "Premium", usd: premium, days: 12, revisions: 2, deliverables: ["Up to three reporting screens, two charts, and role-aware access using your existing sign-in."] },
      ],
      faq: [{ question: "Do I need an existing MERN app?", answer: "Yes. This offer adds reporting to an existing application. Share the version and what is already working." }],
      requirements: ["Provide a redacted sample of the data and explain which reports you need.", "Confirm your current MERN stack and sign-in setup before ordering."],
      exclusions: ["Building an application from scratch", "New authentication systems", "Hosting and ongoing support"],
      thumbnail: "Show a fictional reporting dashboard with a table and a chart. Use the headline MERN Reporting Dashboard.",
      positioning: "A reporting add-on for clients who already have a MERN app.",
      rationale: "The seller's own listing and a public comparable cover MERN dashboards. This draft narrows the scope to existing apps. Prices use the comparable's published tiers as a starting point. Delivery times and revisions are estimates for your review.",
      evidence: [`skill-${skillIndex + 1}`, `gig-${ownIndex + 1}`, `market-${index + 1}`],
    };
  }
}
