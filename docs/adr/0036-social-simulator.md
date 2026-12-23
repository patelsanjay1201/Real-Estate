# ADR 0036: A built-in Meta simulator for social posts

Date: 23 Dec 2026. Status: accepted (follow-up to Marketing M2).

## Context

Publishing to Facebook and Instagram (ADR 0035) needs a Meta app and a public https address before anything can be tried. The owner asked to try the whole flow with test data first: connect accounts, prepare, approve and publish, and see the result. The project rules say a placeholder adapter must never present mock data as live data.

## Decision

- **A third adapter.** `SOCIAL_PROVIDER=simulator` selects `SimulatedSocialGraph`, behind a new `SocialGraph` port that the real `MetaGraph` also implements. The social services depend only on the port. The simulator talks to nothing outside the server. It is refused when `NODE_ENV=production`.
- **Simulated sign-in.** "Connect test accounts (simulated)" goes straight back to the app's return page with a simulated code; no Facebook account is used. It offers two fixed test Pages, the first with a test Instagram account, all named "(simulated)" and with ids in a range Meta does not use. Tokens it issues start with `SIMULATED-`; it refuses any other token, so a real token never reaches it and its tokens are useless on Meta. Tokens are still sealed and stored like real ones, so that path is exercised too. Pasted tokens are refused while simulating.
- **Realistic publishing.** The publisher runs unchanged: leases, retries, Instagram containers and status, the publishing limit, reconcile before retry. The simulator fetches every image through its signed link, as Meta does, so `PUBLIC_API_URL` and the signed links are tested (any http address works, such as `http://localhost:4000`). A caption containing `#simulate_failure` is refused once with a temporary error, to see a retry. What it "publishes" is kept in Redis (`social-sim:*`) for 30 days: the exact text and the type and size of each image.
- **Never mistaken for live data.** `social_accounts.simulated` is set when the account is connected and cannot be changed afterwards (the app role has no UPDATE grant on the column); a check ties it to the simulated sign-in. Every simulated account, post and result says so: a Simulated badge on accounts, targets and posts, a check warning on every post that uses a test account, "(simulated, not on Facebook or Instagram)" in notices, `simulated: true` in the audit and in the `social_post.published` event, no permalink, and a "Simulated posts" page per test account that shows what Meta would have received under a banner saying nothing was published.
- **No mixing.** The publisher holds, with a reason, any post whose account does not match the running adapter: a test account while publishing to Meta, or a real account while simulating. The daily token check skips such accounts, and disconnecting one deletes its token without sending it to the other side. Reconnecting an account across the two is refused.

## Consequences

- The full flow can be tried and demonstrated without a Meta app, and the publisher's logic is exercised end to end in the running app.
- The simulator does not prove that Meta accepts a post; the real-Page test in known issues still has to be done with `SOCIAL_PROVIDER=graph`.
- Simulated posts in Redis disappear after 30 days or when Redis is cleared; the posts in the planner stay, marked Simulated.
- Test accounts stay in the account list, marked Simulated, until disconnected; their posts are held once the server switches to `graph`.
