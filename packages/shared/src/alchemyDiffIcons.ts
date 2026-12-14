// Alchemy diagram paths and dark colors, adapted for light backgrounds (Apache-2.0).
// https://github.com/alchemy-run/alchemy/blob/65c745a65fc463b6655c434ab42b16d010809e87/website/src/components/domain/kinds.ts
export const alchemyDiffIcons = {
  aggregate: {
    light: "#946400",
    dark: "#e3b341",
    path: "M12 3l8 4.5v9L12 21l-8-4.5v-9z M4 7.5l8 4.5 8-4.5 M12 12v9",
  },
  command: { light: "#196eaa", dark: "#4f9fd8", path: "M21 3L10 14 M21 3l-6.5 18-4.5-7-7-4.5z" },
  decision: { light: "#a85612", dark: "#f2a65a", path: "M4 6h4l4 6h8 M4 18h4l4-6 M17 9l3 3-3 3" },
  event: { light: "#b84908", dark: "#f0782f", path: "M13 2L4 14h7l-1 8 9-12h-7z" },
  view: {
    light: "#487a31",
    dark: "#7fb069",
    path: "M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z M12 9a3 3 0 1 0 0 6a3 3 0 1 0 0-6z",
  },
  query: {
    light: "#87642a",
    dark: "#e6d3a8",
    path: "M11 4a7 7 0 1 0 0 14a7 7 0 1 0 0-14z M20 20l-4-4",
  },
  projection: {
    light: "#027b74",
    dark: "#3fb8af",
    path: "M4 6c0-1.7 3.6-3 8-3s8 1.3 8 3-3.6 3-8 3-8-1.3-8-3z M4 6v12c0 1.7 3.6 3 8 3s8-1.3 8-3V6 M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3",
  },
  stream: { light: "#59668d", dark: "#9aa7c7", path: "M3 7h11 M3 12h17 M3 17h11 M17 9l3 3-3 3" },
  policy: {
    light: "#7850aa",
    dark: "#a78bdb",
    path: "M12 3v18 M6 21h12 M5 7h14 M5 7l-3 7a3 3 0 0 0 6 0z M19 7l-3 7a3 3 0 0 0 6 0z",
  },
  saga: {
    light: "#6a7906",
    dark: "#c6d84a",
    path: "M3 3h7v7H3z M14 14h7v7h-7z M6.5 10v4a3 3 0 0 0 3 3H14",
  },
  rejection: {
    light: "#c72f39",
    dark: "#e5484d",
    path: "M12 3a9 9 0 1 0 0 18a9 9 0 1 0 0-18z M9 9l6 6 M15 9l-6 6",
  },
  external: {
    light: "#ae4277",
    dark: "#d97aa8",
    path: "M9 2v6 M15 2v6 M6 8h12v4a6 6 0 0 1-12 0z M12 18v4",
  },
  api: {
    light: "#54514b",
    dark: "#ece8df",
    path: "M12 3a9 9 0 1 0 0 18a9 9 0 1 0 0-18z M3 12h18 M12 3c3 3 3 15 0 18 M12 3c-3 3-3 15 0 18",
  },
  model: {
    light: "#916900",
    dark: "#f5d76e",
    path: "M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9z M19 16v4 M17 18h4",
  },
  // Lucide 0.564.0 (ISC and MIT) fills the five gaps in the diagram set.
  id: { light: "#52637b", dark: "#9eafc9", path: "M4 9L20 9 M4 15L20 15 M10 3L8 21 M16 3L14 21" },
  rewrite: {
    light: "#9b5815",
    dark: "#ecaf66",
    path: "M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z M15 5l4 4",
  },
  compaction: {
    light: "#586694",
    dark: "#9aa7c7",
    path: "M8 3v3a2 2 0 0 1-2 2H3 M21 8h-3a2 2 0 0 1-2-2V3 M3 16h3a2 2 0 0 1 2 2v3 M16 21v-3a2 2 0 0 1 2-2h3",
  },
  context: {
    light: "#166f7d",
    dark: "#58c4c4",
    path: "M8 3H7a2 2 0 0 0-2 2v5a2 2 0 0 1-2 2 2 2 0 0 1 2 2v5c0 1.1.9 2 2 2h1 M16 21h1a2 2 0 0 0 2-2v-5c0-1.1.9-2 2-2a2 2 0 0 1-2-2V5a2 2 0 0 0-2-2h-1",
  },
  middleware: {
    light: "#795699",
    dark: "#c39de8",
    path: "M10 5H3 M12 19H3 M14 3v4 M16 17v4 M21 12h-9 M21 19h-5 M21 5h-7 M8 10v4 M8 12H3",
  },
};

export function alchemyDiffRole(name: string) {
  const role = /\.([a-z]+)\.ts$/i.exec(name)?.[1]?.toLowerCase();
  return role && Object.hasOwn(alchemyDiffIcons, role)
    ? (role as keyof typeof alchemyDiffIcons)
    : undefined;
}
