import path from "node:path";
import sharp from "sharp";

const svg = `
<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#080808"/>
      <stop offset="0.55" stop-color="#0b0b0b"/>
      <stop offset="1" stop-color="#0f0f0f"/>
    </linearGradient>
    <radialGradient id="glow" cx="0.5" cy="0.1" r="0.7">
      <stop offset="0" stop-color="#f5f5f5" stop-opacity="0.12"/>
      <stop offset="1" stop-color="#f5f5f5" stop-opacity="0"/>
    </radialGradient>
    <pattern id="grid" width="40" height="40" patternUnits="userSpaceOnUse">
      <path d="M 40 0 L 0 0 0 40" fill="none" stroke="#373737" stroke-width="1" opacity="0.35"/>
    </pattern>
    <filter id="shadow" x="-20%" y="-20%" width="140%" height="140%">
      <feDropShadow dx="0" dy="18" stdDeviation="24" flood-color="#000" flood-opacity="0.5"/>
    </filter>
  </defs>

  <rect width="1200" height="630" fill="url(#bg)"/>
  <rect width="1200" height="630" fill="url(#grid)"/>
  <rect width="1200" height="630" fill="url(#glow)"/>

  <!-- terminal window -->
  <g filter="url(#shadow)">
    <rect x="64" y="76" width="1072" height="478" rx="18" fill="#121212" stroke="#373737" stroke-width="2"/>
    <path d="M64 118 h1072" stroke="#373737" stroke-width="2"/>
    <rect x="64" y="78" width="1072" height="40" rx="17" fill="#181818"/>
  </g>
  <circle cx="94" cy="98" r="6" fill="#4a4a4a"/>
  <circle cx="116" cy="98" r="6" fill="#6e6e6e"/>
  <circle cx="138" cy="98" r="6" fill="#9a9a9a"/>
  <text x="162" y="103" font-family="monospace" font-size="14" fill="#6e6e6e">justcode — interactive demo</text>
  <text x="1072" y="103" font-family="monospace" font-size="12" fill="#6e6e6e" text-anchor="end">scripted · no model calls</text>

  <!-- header line -->
  <text x="92" y="152" font-family="monospace" font-size="15" fill="#dcdcdc" font-weight="bold">justcode</text>
  <text x="184" y="152" font-family="monospace" font-size="14" fill="#6e6e6e">v0.1.0</text>
  <text x="262" y="152" font-family="monospace" font-size="14" fill="#6e6e6e">|</text>
  <text x="286" y="152" font-family="monospace" font-size="14" fill="#9a9a9a">~/code/justcode</text>
  <text x="470" y="152" font-family="monospace" font-size="14" fill="#f5f5f5">deepseek/deepseek-v4.1-flash-1017</text>
  <circle cx="790" cy="147" r="4" fill="#dcdcdc"/>
  <text x="804" y="152" font-family="monospace" font-size="13" fill="#6e6e6e">online</text>
  <path d="M92 172 h1016" stroke="#373737" stroke-width="1"/>

  <!-- headline -->
  <text x="92" y="300" font-family="monospace" font-size="96" font-weight="bold" fill="#dcdcdc" letter-spacing="-4">Just code<tspan fill="#f5f5f5">.</tspan></text>
  <text x="96" y="348" font-family="monospace" font-size="21" fill="#9a9a9a">A terminal coding assistant with inline diffs, plan mode,</text>
  <text x="96" y="380" font-family="monospace" font-size="21" fill="#9a9a9a">and automatic model fallback.</text>
  <text x="96" y="424" font-family="monospace" font-size="18" fill="#bebebe">No accounts. No telemetry. Any OpenAI-compatible endpoint.</text>

  <!-- install pill -->
  <rect x="92" y="456" width="642" height="52" rx="10" fill="#181818" stroke="#373737" stroke-width="1.5"/>
  <text x="112" y="488" font-family="monospace" font-size="16" fill="#f5f5f5">$</text>
  <text x="132" y="488" font-family="monospace" font-size="15" fill="#dcdcdc">git clone …/justcode.git &amp;&amp; cd justcode &amp;&amp; ./install.sh</text>

  <!-- chips -->
  <g font-family="monospace" font-size="13" fill="#9a9a9a">
    <rect x="754" y="456" width="112" height="24" rx="12" fill="none" stroke="#373737"/>
    <text x="810" y="472" text-anchor="middle">Rust TUI</text>
    <rect x="874" y="456" width="152" height="24" rx="12" fill="none" stroke="#373737"/>
    <text x="950" y="472" text-anchor="middle">OpenAI-compatible</text>
    <rect x="1034" y="456" width="74" height="24" rx="12" fill="none" stroke="#373737"/>
    <text x="1071" y="472" text-anchor="middle">MIT</text>
    <rect x="754" y="486" width="122" height="24" rx="12" fill="none" stroke="#373737"/>
    <text x="815" y="502" text-anchor="middle">plan mode</text>
    <rect x="884" y="486" width="142" height="24" rx="12" fill="none" stroke="#373737"/>
    <text x="955" y="502" text-anchor="middle">fallback models</text>
    <rect x="1034" y="486" width="100" height="24" rx="12" fill="none" stroke="#373737"/>
    <text x="1084" y="502" text-anchor="middle">no telemetry</text>
  </g>
</svg>
`;

await sharp(Buffer.from(svg))
  .png()
  .toFile(path.join(import.meta.dirname, "..", "public", "og.png"));
console.log("wrote public/og.png");
