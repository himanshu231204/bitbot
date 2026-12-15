# workers/agent

Python worker for Google ADK and Ollama. Read versioned JSON messages from stdin and emit proposals or cancellation acknowledgements on stdout. Put model selection and worker dependencies here.

## Optional paid model providers

Keep Ollama as the default. In Settings → Models, let a user add Anthropic with their own API key, test access, select a compatible model and opt in to sharing the active window for visual tasks. Keep secrets in the OS credential store. A plugin such as Gmail grants tool access independently of the selected reasoning model.

- Dispatch recognized local commands directly. Stop and takeover invalidate the active task locally, including any outstanding cloud response.
- For language and structured tool proposals, the Python ADK worker can select Claude through LiteLLM. For Claude's native computer-use toolset, implement a dedicated Anthropic adapter. Return approved screenshots and action results through its client tool loop. Revalidate each proposed action at dispatch, including actions received in a batch.
- Respect per-task cloud spending limits. On timeout or quota failure, report the state and reconcile any pending write before retrying or switching providers.
- Compare direct dispatch, warm Ollama and Claude on identical Windows fixtures. Measure speech end to first correct action, whole-task p50/p95, completion rate, stale actions and cost per successful task. Record network conditions. Choose the default route from those results.

Design only. Verify cloud capability, actual billing and latency with an opted-in account before release.

[ADK LiteLLM connector](https://adk.dev/agents/models/litellm/) · [Claude computer use](https://platform.claude.com/docs/en/agents-and-tools/tool-use/computer-use-tool)

### OpenAI provider

Add OpenAI alongside Claude in Settings → Models. Accept the user's OpenAI API key in the trusted desktop process, test access and list compatible model choices. Explain separate API billing before enabling cloud calls. For selected-window computer use, route the Responses API computer tool through the same scoped driver and cancellation checks. Benchmark this route on the same tasks as Claude and Ollama. This provider is planned.

[Computer use guide](https://developers.openai.com/api/docs/guides/tools-computer-use) · [API billing](https://help.openai.com/en/articles/9039756-managing-billing-for-chatgpt-and-the-api-platform)
