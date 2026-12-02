export const prettyCodeTheme = {
  name: "justcode",
  type: "dark",
  colors: {
    "editor.background": "#0d131c",
    "editor.foreground": "#d8dee9",
  },
  tokenColors: [
    {
      scope: ["comment", "punctuation.definition.comment"],
      settings: { foreground: "#5c6778", fontStyle: "italic" },
    },
    {
      scope: ["keyword", "storage.type", "storage.modifier", "keyword.control"],
      settings: { foreground: "#be95dc" },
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
      settings: { foreground: "#5cc8ff" },
    },
    {
      scope: ["entity.name.type", "support.type", "entity.name.class", "support.class"],
      settings: { foreground: "#e6c07b" },
    },
    {
      scope: ["variable", "variable.other", "entity.name.variable"],
      settings: { foreground: "#d8dee9" },
    },
    {
      scope: ["punctuation", "meta.brace", "meta.paren"],
      settings: { foreground: "#8a97a8" },
    },
    {
      scope: ["entity.name.tag", "support.type.property-name"],
      settings: { foreground: "#5cc8ff" },
    },
    {
      scope: ["markup.heading", "markup.heading.markdown"],
      settings: { foreground: "#5cc8ff", fontStyle: "bold" },
    },
    { scope: ["markup.bold"], settings: { fontStyle: "bold" } },
    { scope: ["markup.italic"], settings: { fontStyle: "italic" } },
    { scope: ["invalid"], settings: { foreground: "#f07178" } },
  ],
};
