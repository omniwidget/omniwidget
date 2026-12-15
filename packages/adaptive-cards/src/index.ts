/**
 * Adaptive Cards, both directions: IR → card (and template + data) for
 * Windows 11 widgets, PWA manifest widgets, Teams and Outlook; card → IR.
 */
export * as Card from "./Card.ts"
export { AdaptiveCardsInput, closeJson, decode, type DecodeOptions, read } from "./Input.ts"
export { AdaptiveCardsOutput, capabilities, makeOutput, type Options, PROMPT_VERB, STATE_VERB, toCard } from "./Output.ts"
export { manifestWidget, sourceTemplate, type TemplateAndData, type TemplateOptions, widgetTemplate } from "./Template.ts"
