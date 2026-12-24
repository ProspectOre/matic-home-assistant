// A name inside a sentence takes the quotation marks of the page's language.
import { expect, test } from "@playwright/test";
import { build } from "esbuild";

const bundle = await build({
  stdin: { contents: 'export { quoted } from "./frontend/map-studio-v4/quotes";', loader: "ts", resolveDir: process.cwd() },
  bundle: true, format: "esm", write: false,
});
const { quoted } = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].contents).toString("base64")}`);

test("a quoted name follows the page's language", () => {
  expect(["en", "es", "es-419", "fr", "fr-CA", "de"].map((locale) => quoted(locale, "Daily"))).toEqual([
    '"Daily"', "“Daily”", "“Daily”", "«\u00a0Daily\u00a0»", "«\u00a0Daily\u00a0»", '"Daily"',
  ]);
});
