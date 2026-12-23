# Setting up the AI model

Lead qualification and the assistant need a language model. Choose one with `LLM_PROVIDER` in the API's environment.

| Choice | Cost | Where lead data goes |
| --- | --- | --- |
| `none` (default) | None | AI features show "not set up" |
| `ollama` | Free on your own machine | Stays on your machine |
| `anthropic` | Pay per use | Sent to Anthropic (see below) |

## Ollama (free)

Install Ollama, run `ollama pull llama3.2`, then set `LLM_PROVIDER=ollama`. `OLLAMA_URL` and `OLLAMA_MODEL` change the address and the model.

## Claude (pay per use)

1. Sign in to the [Claude Console](https://platform.claude.com). API use is billed separately from a Claude subscription.
2. Add billing, and set a spend limit so a mistake cannot run up a large bill.
3. Create an API key. Keep it private: never put it in chat, email or the repository.
4. Set these for the API, in `apps/api/.env` on your computer or in the API service's environment settings on your host, then restart the API:

   ```bash
   LLM_PROVIDER=anthropic
   ANTHROPIC_API_KEY=<your key>
   # ANTHROPIC_MODEL=claude-opus-5-6
   ```

5. Open a test lead and press "Suggest", then ask the assistant a question. The API log shows the tokens each call used.

The key applies to the whole server, so every organization on it shares the same bill.

### Choosing a model

Prices in US dollars per million tokens, December 2026. Check the [pricing page](https://platform.claude.com/docs/en/about-claude/pricing) before relying on them.

| `ANTHROPIC_MODEL` | Input | Output | Use it for |
| --- | --- | --- | --- |
| `claude-opus-5-6` (default) | $4 | $20 | The strongest answers of the three |
| `claude-sonnet-5-6` | $2 | $10 | Half the price |
| `claude-haiku-5-5` | $0.10 | $0.50 | The lowest price (requests up to 100,000 tokens); check its answers on your own data first |

Use a current model. Older ones, such as Haiku 4.5, reject settings the app sends.

### What is sent to Anthropic

- **Lead qualification:** the lead's details and recent notes and messages, without the name, phone and email fields.
- **Assistant:** the question and what it reads to answer it, which includes lead names, tasks, projects and report figures, but not phone or email fields.
- Text typed into notes and messages is sent as written, so it can contain personal details.

Claude Opus 5.6 requires Anthropic to keep this for 30 days. [Anthropic's documentation](https://platform.claude.com/docs/en/build-with-claude/api-and-data-retention) says retained data is not used for training without your express permission. Mention the AI provider in your privacy notice to customers.

### If it does not work

| Message | What to do |
| --- | --- |
| The app does not start: `ANTHROPIC_API_KEY` | The key is missing or too short |
| "did not accept the API key" | Create a new key and set it again |
| "billing problem" or "refused the request (HTTP 400)" | Check billing in the Console; the API log has the reason |
| "does not offer the configured model" | Check the spelling of `ANTHROPIC_MODEL` |
| "at its limit" | Wait a few minutes, or raise the limits in the Console |
| "did not answer in time" | Raise `LLM_TIMEOUT_SECONDS` (60 by default) |
