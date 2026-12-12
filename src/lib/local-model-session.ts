import { invoke } from "@tauri-apps/api/core";
import type { QueryClient } from "@tanstack/react-query";

export type LocalModelConnection = {
  baseUrl: string;
  apiKey: string;
};

let startupPromise: Promise<LocalModelConnection> | null = null;

export async function ensureLocalModelConnection(
  queryClient: QueryClient,
): Promise<LocalModelConnection> {
  const cached = queryClient.getQueryData<LocalModelConnection | null>(["model-connection"]);
  if (cached) return cached;
  if (startupPromise) return startupPromise;

  const pending = (async () => {
    queryClient.setQueryData(["model-boot-state"], "starting");
    queryClient.setQueryData(["model-boot-error"], undefined);

    let status: { installed: boolean; modelPath: string };
    try {
      status = await invoke<{ installed: boolean; modelPath: string }>("get_model_status");
    } catch (error) {
      throw new Error("Amanda could not inspect the installed local model. If this keeps happening, use Repair in Settings. Details: " + (error instanceof Error ? error.message : String(error)));
    }
    let selectedPath = "";
    try {
      selectedPath = window.localStorage.getItem("amanda-selected-model-path") ?? "";
    } catch {
      selectedPath = "";
    }

    if (!selectedPath && status.installed) selectedPath = status.modelPath;
    if (!selectedPath) {
      const models = await invoke<Array<{ path: string; isDefault: boolean }>>("list_local_models");
      selectedPath = models.find((model) => model.isDefault)?.path ?? models[0]?.path ?? "";
    }

    if (!selectedPath) {
      queryClient.setQueryData(["model-boot-state"], "missing");
      throw new Error("No local model is installed. Download a compatible model in Settings before sending a message.");
    }

    let connection: LocalModelConnection | null = null;
    let lastStartError: unknown;
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      try {
        connection = await invoke<LocalModelConnection>("start_local_model", { modelPath: selectedPath });
        break;
      } catch (error) {
        lastStartError = error;
        if (attempt < 3) await new Promise((resolve) => window.setTimeout(resolve, attempt * 1500));
      }
    }
    if (!connection) {
      throw new Error("Amanda tried three times to start the local model but could not. " + (lastStartError instanceof Error ? lastStartError.message : String(lastStartError)));
    }
    let warmupError: unknown;
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      try {
        const testResponse = await fetch(`${connection.baseUrl}/v1/chat/completions`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${connection.apiKey}`,
          },
          signal: AbortSignal.timeout(45_000),
          body: JSON.stringify({
            messages: [{ role: "user", content: "Reply with exactly: Amanda is ready." }],
            max_tokens: 24,
            temperature: 0.1,
            stream: false,
          }),
        });

        if (!testResponse.ok) throw new Error(`The local model warm-up returned HTTP ${testResponse.status}`);
        const testResult = (await testResponse.json()) as {
          choices?: Array<{ message?: { content?: string } }>;
        };
        if (!testResult.choices?.[0]?.message?.content?.trim()) {
          throw new Error("The model started but did not return a chat response.");
        }
        warmupError = undefined;
        break;
      } catch (error) {
        warmupError = error;
        if (attempt < 3) {
          await invoke("stop_local_model").catch(() => undefined);
          await new Promise((resolve) => window.setTimeout(resolve, attempt * 1500));
          connection = await invoke<LocalModelConnection>("start_local_model", { modelPath: selectedPath });
        }
      }
    }
    if (warmupError) {
      await invoke("stop_local_model").catch(() => undefined);
      throw new Error("Amanda started the local runtime, but its test response failed after three attempts. " + (warmupError instanceof Error ? warmupError.message : String(warmupError)));
    }

    queryClient.setQueryData(["model-connection"], connection);
    queryClient.setQueryData(["model-boot-state"], "ready");
    void queryClient.invalidateQueries({ queryKey: ["model-status"] });
    return connection;
  })()
    .catch((error: unknown) => {
      queryClient.setQueryData(["model-boot-state"], "error");
      queryClient.setQueryData(
        ["model-boot-error"],
        error instanceof Error ? error.message : String(error),
      );
      throw error;
    })
    .finally(() => {
      startupPromise = null;
    });

  startupPromise = pending;
  return pending;
}

export async function stopLocalModel(queryClient: QueryClient): Promise<void> {
  await invoke("stop_local_model");
  queryClient.setQueryData(["model-connection"], null);
  queryClient.setQueryData(["model-boot-state"], "idle");
  queryClient.setQueryData(["model-boot-error"], undefined);
  void queryClient.invalidateQueries({ queryKey: ["model-status"] });
}
