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
      settings: { foreground: "#5cc8ff" },
    },
    {
      scope: ["string", "string.quoted", "constant.other.symbol"],
      settings: { foreground: "#84d672" },
    },
    {
      scope: ["constant.numeric", "constant.language", "constant.character"],
      settings: { foreground: "#e6c07b" },
    },
    {
      scope: ["entity.name.function", "support.function", "meta.function-call"],
      settings: { foreground: "#be95dc" },
    },
    {
      scope: ["entity.name.type", "support.type", "entity.name.class", "support.class"],
      settings: { foreground: "#5cc8ff" },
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
      settings: { foreground: "#be95dc" },
    },
    {
      scope: ["markup.heading", "markup.heading.markdown"],
      settings: { foreground: "#5cc8ff", fontStyle: "bold" },
    },
    { scope: ["markup.bold"], settings: { fontStyle: "bold" } },
    { scope: ["markup.italic"], settings: { fontStyle: "italic" } },
    {
      scope: ["invalid"],
      settings: { foreground: "#f07178", fontStyle: "underline" },
    },
  ],
};
