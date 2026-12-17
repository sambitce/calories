# Putting Calories on your iPhone (free)

The app is just these files: `index.html`, `styles.css`, `app.js`, `sw.js`, `manifest.json`, and the three `icon-*.png` files.
They need to be on an **https** website so your iPhone can open it and use the camera for barcodes.
GitHub Pages does this for free.

## 1. Put the files on GitHub Pages (one time, ~10 minutes)
1. Create a free account at github.com.
2. Click **+ → New repository**. Name it `calories`, set it to **Public**, and tick **Add a README**. Click **Create repository**.
   (Free GitHub Pages needs a public repository. Only the app's code is public. Your food log stays on your phone and is never uploaded.)
3. In the new repository, click **Add file → Upload files**, drag in all the app files listed above, and click **Commit changes**.
4. Go to **Settings → Pages**. Under "Branch," choose `main` and `/ (root)`, then click **Save**.
5. After a minute, the page shows your address, e.g. `https://YOUR-NAME.github.io/calories/`.

## 2. Install it on your iPhone
1. Open that address in **Safari** (it must be Safari).
2. Tap the **Share** button → **Add to Home Screen** → **Add**.
3. Open it from the new **Calories** icon. Always use the icon, not a Safari tab: they keep separate data.
4. Go to **Settings** in the app and fill in your profile.

## 3. Updating the app later
Upload the changed files to the same repository again. The phone picks up the new version
the next time you open the app, or the time after that.

## Backups and asking Claude for a review
- **Settings → Copy summary for Claude** copies your profile, daily totals, foods, and weigh-ins as text.
  Paste it into a chat with Claude.
- **Settings → Save full backup (JSON)** saves everything to Files or iCloud Drive. Do this every week or two.
  If you ever delete the Home Screen icon, iOS deletes the app's data with it. **Restore from a backup file** brings it back.

## Food data sources (free)
- **USDA FoodData Central**: basic foods ("banana," "cooked white rice"). It works without a key, but the shared demo key
  is rate-limited. If searches start failing, get a free key at https://fdc.nal.usda.gov/api-key-signup and paste it
  in Settings.
- **Open Food Facts**: packaged foods and barcodes. Coverage of local or regional brands varies.
  For anything missing, create it under **My Foods**.
