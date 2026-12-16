# UrBuddy Málaga

A bilingual appointment service for people who are new to Málaga and need local help with paperwork, language, or everyday tasks.

## Preview

Serve the site with `python3 -m http.server 8000 --bind 127.0.0.1 --directory site` and open `http://127.0.0.1:8000`. No build step is required.

With both backend settings blank, the site runs in demo mode. Use a sample email and code `123456`. After requesting a time, open **My appointments** to confirm the visit under **Buddy requests**, enter a meeting plan, mark the visit complete, and leave a rating under **Your requests**. Demo data stays in browser storage, the code is simulated, and the demo allows immediate completion. In live mode, only the assigned buddy can confirm or decline, and completion opens after the scheduled end.

## Local integration checks

Start the UrBuddy Supabase stack with `supabase start`. This repo uses its own ports, with the API on 55321, PostgreSQL on 55322, and Mailpit on 55324. The local email templates deliver one-time codes to Mailpit.

With Node.js 24+, PostgreSQL's `psql`, and Chrome installed, run the browser and mail worker checks. The browser test creates fixture accounts in the local database and never sends email or messages to external recipients.

```sh
qa_dir="$(mktemp -d)"
npm install --prefix "$qa_dir" playwright-core @supabase/supabase-js@2.109.0 standardwebhooks@1.0.0
URBUDDY_QA_DIR="$qa_dir" node tests/local-e2e.mjs
node tests/mail-worker.mjs
URBUDDY_QA_DIR="$qa_dir" node tests/auth-email.mjs

```

Set `URBUDDY_CHROME` to the Chrome or Chromium executable if it differs from the macOS default in the script. For a native Supabase stack, set `URBUDDY_STATUS_FILE` to its JSON status output instead of using `supabase status`. Treat that file as credentials. The test only accepts the UrBuddy loopback API and serves the site on 55330 during the run.

## Deploy on GitHub Pages

1. Configure the Supabase backend below before opening the service to real requests.
2. In your GitHub repository, select **Settings → Pages → Source → GitHub Actions**. Under **Settings → Secrets and variables → Actions → Variables**, add `SUPABASE_URL` and `SUPABASE_PUBLISHABLE_KEY` from your Supabase project. Both values are public. Use the `sb_publishable_` key.
3. Push the project to `main` or run **Deploy UrBuddy to GitHub Pages** under Actions. The workflow publishes only the `site/` directory, and relative paths support GitHub Pages project URLs.

[GitHub Pages publishing setup](https://docs.github.com/en/pages/getting-started-with-github-pages/configuring-a-publishing-source-for-your-github-pages-site)

## Configure live booking and email

1. Create a **separate Supabase project named UrBuddy**. The same Supabase organization can hold both UrBuddy and Padel Connect. Compare their project references in the Supabase Dashboard before linking. Run `supabase link --project-ref URBUDDY_PROJECT_REF`, confirm `supabase/.temp/project-ref` matches UrBuddy, and then run `supabase db push`. Use UrBuddy's project URL, API key, Auth settings, and Edge Function secrets throughout.
2. Enable email sign-ups and confirmation. Deploy `send-auth-email` with `supabase functions deploy send-auth-email --no-verify-jwt`. In UrBuddy Auth Hooks, register its hosted HTTPS URL as the **Send Email** hook and use the same signing secret as `SEND_EMAIL_HOOK_SECRET` in UrBuddy Edge Function Secrets. The hook sends one-time codes through the Resend API using the same `RESEND_API_KEY` and `MAIL_FROM` as the appointment worker. Local development defaults to Mailpit. [Supabase Send Email Hook](https://supabase.com/docs/guides/auth/auth-hooks/send-email-hook)

3. In UrBuddy's Supabase Edge Function Secrets, set `RESEND_API_KEY` to the UrBuddy sending key, `MAIL_FROM` to `UrBuddy <urbuddy@k-aayii.es>`, `URBUDDY_SITE_URL` to the published Pages URL, and `APPOINTMENT_MAIL_TOKEN` to a random secret (for example, generate one locally with `openssl rand -hex 32`). Deploy with `supabase functions deploy send-appointment-mail --no-verify-jwt`. The function checks the dedicated worker token before accessing the outbox. [Resend Email API](https://resend.com/features/email-api)
4. Enable Supabase Cron and the `pg_net` extension. In Vault, create `urbuddy_project_url` with your Supabase project URL and `urbuddy_mail_token` with the exact secret from step 3. Run this SQL as the project owner. [Scheduling Edge Functions](https://supabase.com/docs/guides/functions/schedule-functions)

```sql
select cron.schedule('urbuddy-appointment-mail', '* * * * *', $job$
  select net.http_post(
    url := (select decrypted_secret from vault.decrypted_secrets where name = 'urbuddy_project_url')
      || '/functions/v1/send-appointment-mail',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'urbuddy_mail_token')
    ),
    body := '{}'::jsonb,
    timeout_milliseconds := 65000
  );
$job$);
```

5. Applicants choose **Become a buddy**, verify their email, and submit two WhatsApp usernames. On their verification page, they choose **Create WhatsApp message** for each username and send the generated message to that person. Each link expires after seven days. Creating a replacement invalidates the previous unused link for that reference.

6. Each referee opens their link and verifies their own email. The page shows the applicant's name and asks the referee to attest that they know the applicant and, to the best of their knowledge, the person is not using UrBuddy to harm anyone. The referee also consents to displaying their username to signed-in users with verified email. They then press **Confirm reference**. The applicant's account cannot confirm either reference, and one referee account cannot confirm both.

7. After two valid references confirm, the buddy is automatically marked as verified, appears in Browse buddies, and can publish one-hour slots from **My appointments**. A confirmation is an endorsement based on personal knowledge. If an endorsement is disputed, UrBuddy operators can review the confirmed account through the SQL Editor.

```sql
select r.handle, b.display_name, referee.email as referee_account_email, r.verified_at, r.revoked_at
from public.whatsapp_references r
join public.buddies b on b.id = r.buddy
join auth.users u on u.id = b.id
left join auth.users referee on referee.id = r.verified_by
where lower(u.email) = 'buddy@example.com';
```

Signed-in users with verified email see **Verified by @username** in the directory and can copy the username for WhatsApp. Reference email addresses remain visible only to operators. If a referee withdraws consent to display their handle, set `share_handle` to `false`. If they withdraw the endorsement, set `revoked_at` to `now()`. [WhatsApp usernames](https://faq.whatsapp.com/2535820043482794/?cms_platform=web)

Falling below two valid references hides the buddy and their availability and stops new bookings and confirmations. Operators should follow up on any existing bookings.

When publishing an hour, buddies choose **Free**, **Set a price** in euros, or **To be discussed/agreed**. Requesters see that choice when selecting a slot and reviewing their request. The appointment retains the listed price option at the time of booking. Earlier slots with no set price also show **To be discussed/agreed**. Use request notes to raise fee or expense questions and agree on the total directly before the visit. UrBuddy does not collect payments.

Use a separate requester account for a live test. Request a slot, confirm it from the buddy account, confirm that the slot has disappeared from public availability, and check both inboxes. Look at Cron runs and the `appointment_mail` table if delivery fails. Unsent jobs retry automatically with backoff and stable idempotency keys. The application stores confirmed appointments as busy and offers an `.ics` download. Ongoing Google and Outlook calendar sync would be a separate integration.

## Ideas for a second release

- Buddy profiles and approval tools with languages, neighborhoods, and types of help.
- Appointment reminders and one-click rescheduling while keeping the original slot until the replacement is secured.
- Optional Google and Outlook calendar sync for volunteer availability.
- Málaga newcomer checklists with links to official city services and common appointment preparation steps.
- An operations view for unanswered requests, volunteer coverage, and reports.

The homepage image is a generated illustration of Málaga in a photographic style. Asset `site/assets/malaga-old-town.jpg`. Built-in image generation prompt: “Create an editorial travel photo of the historic center of Málaga, Spain, from street level in a charming narrow pedestrian street, looking straight down the street toward the ornate bell tower of Malaga Cathedral in the middle distance.” The brief also specified Andalusian architecture, warm late-afternoon light, a wide composition, and no text.
