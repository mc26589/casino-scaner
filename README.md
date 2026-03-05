# Next.js Casino Domain Scanner

A real-time tracking dashboard for newly registered online casino domains using Next.js (App Router), deployed on Vercel, with code hosted on GitHub, and data saved to Google Sheets.

## Overview
- **Frontend**: Connects to the CertStream WebSocket (`wss://certstream.calidog.io/`), filtering for domains containing keywords like `casino`, `bet`, `slot`, `poker`, `gamble`, etc.
- **Backend**: A Next.js API route (`/api/save-domain`) that authenticates using a Google Service Account via the `google-spreadsheet` package. It appends any caught domain and its timestamp as a new row in a remote Google Sheet.

## Prerequisites
1. **Google Cloud Console**: Create a project, enable the "Google Sheets API", and create a Service Account. Find the email, create a JSON key to get the `private_key`.
2. **Google Sheets**: Create a blank Google Sheet. Share it as "Editor" with the `GOOGLE_SERVICE_ACCOUNT_EMAIL` you created above.
3. Grab the **Google Sheet ID** from the spreadsheet URL (e.g. `https://docs.google.com/spreadsheets/d/<GOOGLE_SHEET_ID>/edit`).

## Local Setup

1. Rename `.env.example` to `.env.local` or create a new `.env.local` file.
2. Add your Google credentials to `.env.local`:
   ```bash
   GOOGLE_SERVICE_ACCOUNT_EMAIL="your-service-account-email@project-id.iam.gserviceaccount.com"
   GOOGLE_PRIVATE_KEY="-----BEGIN PRIVATE KEY-----\nYOUR_LONG_PRIVATE_KEY_HERE\n-----END PRIVATE KEY-----\n"
   GOOGLE_SHEET_ID="your-google-sheet-id"
   ```
3. Run the development server:
   ```bash
   npm run dev
   ```
4. Open [http://localhost:3000](http://localhost:3000)

## Vercel Deployment Instructions

1. Push this repository to GitHub (see below).
2. Go to your [Vercel Dashboard](https://vercel.com/dashboard).
3. Click **Add New** -> **Project**.
4. Import your GitHub repository.
5. In the **Environment Variables** section, add the following 3 variables exactly as they appear in your local `.env.local`:
   - `GOOGLE_SERVICE_ACCOUNT_EMAIL`
   - `GOOGLE_PRIVATE_KEY` 
   - `GOOGLE_SHEET_ID`
   *(Make sure to copy the entire private key including `-----BEGIN...` and `-----END...`)*
6. Click **Deploy**.

## Linking to GitHub

If you haven't linked the project to GitHub yet, run the following commands in the `casino-scanner` folder:
```bash
git init
git add .
git commit -m "Initial commit: Casino domain scanner"
git branch -M main
git remote add origin https://github.com/<YOUR_GITHUB_USERNAME>/<YOUR_REPO_NAME>.git
git push -u origin main
```
