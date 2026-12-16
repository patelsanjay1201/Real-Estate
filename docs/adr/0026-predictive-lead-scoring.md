# ADR 0026: Predictive lead scoring

Date: 16 Dec 2026. Status: accepted (Milestone 5.3), defaults to be confirmed by the owner.

## Context

Sales teams want to know which open leads to call first. The rule-based and AI qualification scores (Milestone 3.3) describe a lead; they do not say how likely it is to book. The organization's own history does: past leads that booked, and what happened to them early on. The owner wants free tools, the project rules say AI output stays marked as a suggestion, and nothing may be invented.

## Decision

- **Label.** A past lead counts as booked if it got a booking that was confirmed (or confirmed and later cancelled) within 90 days of arriving. Only leads that arrived 90 to 730 days ago are used, so every label is final. Merged leads are left out.
- **Features.** Only facts known in a lead's first 7 days: source, whether it has a campaign, a project, a budget, bedrooms, a unit type or other requirements, how fast it was first answered (15 minutes, an hour, a day, later, never), how many calls and messages there were (0, 1–2, 3–5, 6+), whether the customer wrote or called in, whether it was a repeat inquiry, and whether a site visit was scheduled. Later facts (stage, visits completed) would leak the answer.
- **Model.** Logistic regression with L2 regularization, trained by batch gradient descent in TypeScript (no new dependency, no external service). Weights are readable, so each score shows the four facts that moved it most.
- **Quality.** A stratified fifth of past leads (every fifth booked and every fifth not booked) is held back to measure AUC; the stored model is then trained on all of them. Below AUC 0.6 the model is marked weak on the page. Training needs at least 50 past leads and 5 bookings, otherwise it refuses and says how many it found.
- **Storage.** `lead_score_models` (versioned weights and metrics; one active per organization by a partial unique index) and `lead_predictions` (one per lead and model, probability in basis points with a database check). Both have forced row-level security. Retraining retires the old version.
- **Scoring.** Open leads without a confirmed booking are scored on training and again daily by a BullMQ job (one organization failing does not stop the others). Leads younger than 7 days are marked "first week not over".
- **Display.** Shown as an AI suggestion with the probability, a band against the organization's usual rate (High at twice or more, Low at half or less), the reasons and the model version. Never used to change a lead automatically.
- **Permissions.** `scoring:manage` (owner, org admin, sales head) trains and sees the weights; predictions and the "Likely to book" list follow `lead:read` and data scope.

## Consequences

- Small organizations will not have enough history at first; the page says so.
- The model learns from past team behaviour, so it can repeat old habits (for example a source the team ignored looks bad).
- Retraining is manual; the daily job only rescores.
