import type { Provider } from "../types";
import { awsProvider } from "./aws";
import { anthropicProvider } from "./anthropic";
import { geminiProvider, googleCloudProvider } from "./gemini";
import { elevenlabsProvider } from "./elevenlabs";

/**
 * Provider registry. To add a provider: write a module that implements `Provider`
 * (see ../types.ts), add it here, and add its secrets to the README.
 * The order here is the order of the cards and of the chart colours.
 */
export const PROVIDERS: Provider[] = [
  awsProvider,
  googleCloudProvider,
  anthropicProvider,
  geminiProvider,
  elevenlabsProvider,
];

export function getProvider(id: string): Provider | undefined {
  return PROVIDERS.find((p) => p.id === id);
}
