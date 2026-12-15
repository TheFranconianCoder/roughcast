export interface ConfirmRequest {
  title: string;
  message?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
}

export interface PromptRequest {
  title: string;
  message?: string;
  value: string;
  inputLabel?: string;
  confirmLabel?: string;
  cancelLabel?: string;
}

export const confirmDialog = $state<{ request: ConfirmRequest | null }>({ request: null });
export const promptDialog = $state<{ request: PromptRequest | null }>({ request: null });

let confirmResolver: ((confirmed: boolean) => void) | null = null;
let promptResolver: ((value: string | null) => void) | null = null;

/** Asks in the app's own dialog instead of the browser's native confirm. */
export function confirm(request: ConfirmRequest): Promise<boolean> {
  settlePrompt(null);
  confirmResolver?.(false);
  confirmDialog.request = request;
  return new Promise<boolean>((resolve) => {
    confirmResolver = resolve;
  });
}

export function settleConfirm(confirmed: boolean): void {
  confirmDialog.request = null;
  const resolve = confirmResolver;
  confirmResolver = null;
  resolve?.(confirmed);
}

/** Asks for a single text value in the app's own dialog instead of the native prompt. */
export function promptText(request: PromptRequest): Promise<string | null> {
  settleConfirm(false);
  promptResolver?.(null);
  promptDialog.request = request;
  return new Promise<string | null>((resolve) => {
    promptResolver = resolve;
  });
}

export function settlePrompt(value: string | null): void {
  promptDialog.request = null;
  const resolve = promptResolver;
  promptResolver = null;
  resolve?.(value);
}
