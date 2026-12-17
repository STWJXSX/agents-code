import type { TranscriptItem, UserMessage } from './shared/protocol';

/** Some provider errors arrive as text without a machine-readable reason. */
export function isQuotaError(error: string): boolean {
  return /\b(?:usage[_ ]limit[_ ](?:exceeded|reached)|rate[_ ]limit[_ ](?:exceeded|reached)|insufficient[_ ]quota|quota (?:exceeded|exhausted)|(?:hit|reached) your (?:usage |weekly |daily |5-hour |session |(?:Claude|Codex) )?limit)\b/i.test(error);
}

/** Send the prior conversation as context for the new request. */
export function buildHistoryPrompt(items: TranscriptItem[], request: UserMessage, supportsImages: boolean): UserMessage {
  const history: object[] = [];
  const images: UserMessage['images'] = [];
  const paths = new Set<string>();
  for (const item of items) {
    switch (item.kind) {
      case 'user': {
        const attachments = item.images.map((image) => {
          const index = supportsImages ? images.push(image) : undefined;
          return { name: image.name ?? 'Attached image', image: index };
        });
        history.push({ role: 'user', text: item.text, ...(attachments.length && { attachments }) });
        break;
      }
      case 'assistant':
        history.push({ role: 'assistant', text: item.text });
        break;
      case 'question':
        if (item.answers) history.push({ questions: item.questions, answers: item.answers });
        break;
      case 'tool':
        for (const diff of item.diffs ?? []) if (diff.path) paths.add(diff.path);
        break;
    }
  }

  return {
    text: [
      'The conversation history below is reference material. Follow the new request after it. Resume earlier tasks only if the new request asks you to.',
      'The workspace may already contain changes from the earlier turns. Inspect relevant files before acting and avoid repeating actions with external effects.',
      'Conversation history (JSON)',
      JSON.stringify(history),
      ...(paths.size ? ['Files mentioned in earlier edits (verify on disk)', JSON.stringify([...paths])] : []),
      ...(images.length ? ['Historical images are numbered in attachment order, starting at 1. Any images for the new request follow them.'] : []),
      'New user request',
      request.text || '(See attached image.)',
    ].join('\n\n'),
    images: [...images, ...request.images],
  };
}
