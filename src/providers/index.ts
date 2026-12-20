import type { Provider } from "../types";
import { awsProvider } from "./aws";
import { anthropicProvider } from "./anthropic";
import { geminiProvider, googleCloudProvider } from "./gemini";
import { elevenlabsProvider } from "./elevenlabs";
import { azureProvider } from "./azure";
import { cloudflareProvider } from "./cloudflare";
import { deepgramProvider } from "./deepgram";
import { digitaloceanProvider } from "./digitalocean";
import { githubProvider } from "./github";
import { linodeProvider } from "./linode";
import { mongodbProvider } from "./mongodb";
import { openaiProvider } from "./openai";
import { openrouterProvider } from "./openrouter";
import { togetherProvider } from "./together";
import { twilioProvider } from "./twilio";
import { vercelProvider } from "./vercel";

/**
 * Provider registry. To add a provider: write a module that implements `Provider`
 * (see ../types.ts), add it here, and add its secrets to the README.
 * The order here is the order of the cards and of the chart colours.
 */
export const PROVIDERS: Provider[] = [
  // Cloud
  awsProvider,
  googleCloudProvider,
  azureProvider,
  cloudflareProvider,
  digitaloceanProvider,
  linodeProvider,
  // AI APIs
  anthropicProvider,
  openaiProvider,
  geminiProvider,
  openrouterProvider,
  elevenlabsProvider,
  deepgramProvider,
  togetherProvider,
  // Developer platforms
  vercelProvider,
  githubProvider,
  mongodbProvider,
  // Communications
  twilioProvider,
];

export function getProvider(id: string): Provider | undefined {
  return PROVIDERS.find((p) => p.id === id);
}
