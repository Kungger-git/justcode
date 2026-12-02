export const site = {
  name: "justcode",
  tagline: "Just code.",
  description:
    "A full-screen terminal coding assistant with inline diffs, plan mode, and automatic model fallback. Bring any OpenAI-compatible endpoint. No accounts, no telemetry.",
  url: process.env.NEXT_PUBLIC_SITE_URL ?? "https://justcode-virid.vercel.app",
  repo: "https://github.com/Kungger-git/justcode",
  repoBranch: "master",
  license: "MIT",
  install: "git clone https://github.com/Kungger-git/justcode.git && cd justcode && ./install.sh",
  npm: "https://www.npmjs.com/package/justcode",
  icon: "/favicon.svg",
} as const;

export const navLinks = [
  { href: "/#demo", label: "Demo" },
  { href: "/#features", label: "Features" },
  { href: "/wiki/", label: "Wiki" },
  { href: "/providers/", label: "Providers" },
  { href: "/cheatsheet/", label: "Cheatsheet" },
  { href: "/faq/", label: "FAQ" },
] as const;

export const footerGroups = [
  {
    title: "Product",
    links: [
      { href: "/#features", label: "Features" },
      { href: "/#demo", label: "Interactive demo" },
      { href: "/providers/", label: "Providers" },
      { href: "/cheatsheet/", label: "Cheatsheet" },
    ],
  },
  {
    title: "Documentation",
    links: [
      { href: "/wiki/", label: "Wiki home" },
      { href: "/wiki/installation/", label: "Installation" },
      { href: "/wiki/configuration/", label: "Configuration" },
      { href: "/wiki/troubleshooting/", label: "Troubleshooting" },
    ],
  },
  {
    title: "Project",
    links: [
      { href: "/architecture/", label: "Architecture" },
      { href: "/wiki/security/", label: "Security & privacy" },
      { href: "/wiki/development/", label: "Development" },
      { href: "https://github.com/Kungger-git/justcode", label: "GitHub", external: true },
    ],
  },
] as const;
