export const prettyCodeTheme = {
  name: "justcode-mono",
  type: "dark",
  colors: {
    "editor.background": "#141414",
    "editor.foreground": "#dcdcdc",
  },
  tokenColors: [
    {
      scope: ["comment", "punctuation.definition.comment"],
      settings: { foreground: "#6e6e6e", fontStyle: "italic" },
    },
    {
      scope: ["keyword", "storage.type", "storage.modifier", "keyword.control"],
      settings: { foreground: "#f5f5f5" },
    },
    {
      scope: ["string", "string.quoted", "constant.other.symbol"],
      settings: { foreground: "#bebebe" },
    },
    {
      scope: ["constant.numeric", "constant.language", "constant.character"],
      settings: { foreground: "#dcdcdc" },
    },
    {
      scope: ["entity.name.function", "support.function", "meta.function-call"],
      settings: { foreground: "#f0f0f0" },
    },
    {
      scope: ["entity.name.type", "support.type", "entity.name.class", "support.class"],
      settings: { foreground: "#c8c8c8" },
    },
    {
      scope: ["variable", "variable.other", "entity.name.variable"],
      settings: { foreground: "#dcdcdc" },
    },
    {
      scope: ["punctuation", "meta.brace", "meta.paren"],
      settings: { foreground: "#8c8c8c" },
    },
    {
      scope: ["entity.name.tag", "support.type.property-name"],
      settings: { foreground: "#e0e0e0" },
    },
    {
      scope: ["markup.heading", "markup.heading.markdown"],
      settings: { foreground: "#f5f5f5", fontStyle: "bold" },
    },
    { scope: ["markup.bold"], settings: { fontStyle: "bold" } },
    { scope: ["markup.italic"], settings: { fontStyle: "italic" } },
    {
      scope: ["invalid"],
      settings: { foreground: "#ffffff", fontStyle: "underline" },
    },
  ],
};
