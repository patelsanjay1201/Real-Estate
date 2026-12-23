# Setting up scheduled Facebook and Instagram posts

The social planner publishes to Facebook Pages and Instagram professional (business or creator) accounts through Meta's Graph API. Meta does not charge for this. You need a Meta app, which is free. Until it is set up, the planner still works for preparing and approving posts, and the Accounts page shows "Not connected".

## Trying it first with test data (no Meta app)

Set `SOCIAL_PROVIDER=simulator` (development and testing only; refused in production) and `PUBLIC_API_URL=http://localhost:4000`, then restart the API. The Accounts page shows a Simulator banner and a "Connect test accounts (simulated)" button: it signs in without Facebook and offers two test Pages and a test Instagram account, all marked Simulated. Posts to them go through the same checks, approval and publisher as real ones, but nothing reaches Facebook or Instagram. Each test account has a "View simulated posts" page with exactly what Meta would have received. Put `#simulate_failure` in a caption to see one failed try and the retry. See ADR 0038.

When you move to the real Meta app, switch to `SOCIAL_PROVIDER=graph` and disconnect the test accounts; posts for them are held, never sent to Meta.

## 1. What you need first

- A Facebook Page, and a Facebook account that has full control of it (Admin, or "Facebook access with full control" in the Page's settings).
- For Instagram: an Instagram professional account linked to that Page (Instagram app: Settings, Account type and tools; then link it in the Page's settings under Linked accounts).
- A public https address for the API. Meta fetches post images from it, so `http://localhost` is not enough for publishing. A domain with a certificate (or a tunnel such as Cloudflare Tunnel for a test) works.

## 2. Create the Meta app

1. Go to developers.facebook.com, My Apps, Create app. Choose the use case for managing a business's Pages and Instagram content (Meta renames these options from time to time; pick the one that offers Facebook Login for Business and the Pages and Instagram permissions).
2. In the app's settings (Basic), copy the App ID and App secret.
3. Add the Facebook Login product. Under its settings, add this as a Valid OAuth Redirect URI, exactly as the Accounts page shows it:

   `https://<your web address>/social/accounts/facebook`

4. Request these permissions: `pages_show_list`, `pages_read_engagement`, `pages_manage_posts`, `business_management`, `instagram_basic`, `instagram_content_publish`. While the app is in development mode, only people with a role on the app (Admin, Developer or Tester) can sign in, which is enough for your own Pages. For other people's Pages, Meta's app review and business verification are needed.

## 3. Configure the server

Set these environment variables for the API (never in code, never in the repository):

```bash
SOCIAL_PROVIDER=graph
META_APP_ID=<App ID>
META_APP_SECRET=<App secret>
SECRETS_KEY=<32 random bytes, base64>     # already set if WhatsApp or lead ads are in use
PUBLIC_API_URL=https://<public address of the API>
WEB_ORIGIN=https://<your web address>      # the redirect URI is built from its first entry
# MEDIA_MAX_MB=20
# META_GRAPH_VERSION=v25.0
```

Restart the API. The Accounts page's setup list shows what is still missing.

## 4. Connect the accounts

1. Sign in as an Org Admin or Marketing Manager and open Social planner, Accounts.
2. Choose Connect with Facebook, sign in, and allow the Pages (and their Instagram accounts) when Facebook asks.
3. Back in the app, choose which Pages and Instagram accounts to connect.
4. Optionally limit each account to some projects and to some people under "Projects and people".

If Facebook Login cannot be used, paste a Page access token instead (from the Graph API Explorer with the permissions above). It is stored encrypted and never shown again.

## 5. Check it works

1. Upload an image in Media library.
2. Make a post for a few minutes from now, choose the account, save, and submit it. If it needs approval, another person approves it.
3. Within a minute of its time the post's Accounts list shows Published with a link to the post.

## When something goes wrong

- **Needs reconnecting**: the token expired, the password changed, or a permission was removed. Connect with Facebook again; queued posts for that account are held and can be retried afterwards.
- **Failed** with "Meta cannot fetch the images": `PUBLIC_API_URL` is missing or not reachable from the internet over https.
- **Check on Meta**: the publisher could not tell whether Meta made the post. Look at the Page or account; mark it published with its link if it is there, or Retry if it is not.
- **On hold** because it was late: the post's time passed by more than the late window (Festivals and rules, Approval and publishing). Retry to publish it now, or cancel it.

Meta changes its dashboards, permission names and limits. Check Meta's current documentation if a step above no longer matches.
