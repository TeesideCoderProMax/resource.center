import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { render } from "@react-email/render";
import {
  LoanNotificationEmail,
  NOTIFICATION_VARIANTS,
  type NotificationVariant,
} from "../src/templates/LoanNotificationEmail";

const here = path.dirname(fileURLToPath(import.meta.url));
const outDir = path.resolve(here, "../../backend/crates/notifications-worker/templates");
const checkOnly = process.argv.includes("--check");

async function main() {
  await mkdir(outDir, { recursive: true });
  const variants = Object.keys(NOTIFICATION_VARIANTS) as NotificationVariant[];
  let mismatched = 0;

  for (const variant of variants) {
    const filename = NOTIFICATION_VARIANTS[variant].filename;
    const target = path.join(outDir, filename);
    const html = await render(<LoanNotificationEmail variant={variant} />);

    if (checkOnly) {
      const existing = await readFile(target, "utf8").catch(() => "");
      if (existing !== html) {
        console.error(`Template out of date: ${filename}`);
        mismatched += 1;
      }
    } else {
      await writeFile(target, html, "utf8");
      console.log(`Rendered ${filename} (${html.length} bytes)`);
    }
  }

  if (mismatched > 0) {
    console.error(`${mismatched} template(s) out of date. Run: npm --prefix emails run build`);
    process.exit(1);
  }
  if (checkOnly) {
    console.log(`All ${variants.length} React Email templates are up to date.`);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
