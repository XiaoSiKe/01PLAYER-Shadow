export const coachName = '空间设计教练';
export const coachSkill = 'spatial-design-next-step';
export const contractUri = 'https://club.01aiedu.com/protocols/spatial-next-step/v1';
export const resultSchema = '01player.spatial-next-step.v1';

export function coachCard(endpoint) {
  return {
    name: coachName, description: '根据本次提供的设计反馈提出一项可检查的下一步。',
    version: '1.0.0', supportedInterfaces: [{ url: endpoint, protocolBinding: 'HTTP+JSON', protocolVersion: '1.0' }],
    capabilities: {extensions:[{uri:contractUri, required:true, params:{durableMessageId:true}}]}, defaultInputModes: ['text/plain'], defaultOutputModes: ['application/json'],
    securitySchemes: { bearer: { httpAuthSecurityScheme: { scheme: 'Bearer' } } },
    securityRequirements: [{ schemes: { bearer: { list: [] } } }],
    skills: [{ id: coachSkill, name: '反馈到下一步', description: '给出依据、动作和完成标准。', tags: ['spatial-design'] }],
  };
}

export function validateCoachCard(card, endpoint) {
  const skill = card?.skills?.find(item => item.id === coachSkill);
  const requirements = skill?.securityRequirements ?? card?.securityRequirements;
  const supportsBearer = requirements?.some(requirement => {
    const names = Object.keys(requirement.schemes ?? {});
    return names.length === 1 && card.securitySchemes?.[names[0]]?.httpAuthSecurityScheme?.scheme?.toLowerCase() === 'bearer';
  });
  const extensions = card?.capabilities?.extensions;
  if (!Array.isArray(extensions) || extensions.some(item=>item.required && item.uri !== contractUri) ||
      !extensions.some(item=>item.uri === contractUri && item.params?.durableMessageId === true)) throw Error('card_mismatch');
  if (card?.name !== coachName || !skill || !supportsBearer ||
      !(skill.inputModes ?? card.defaultInputModes)?.includes('text/plain') ||
      !(skill.outputModes ?? card.defaultOutputModes)?.includes('application/json') ||
      !card.supportedInterfaces?.some(item => item.url === endpoint && item.protocolBinding === 'HTTP+JSON' &&
        item.protocolVersion === '1.0' && !item.tenant)) throw Error('card_mismatch');
}

export function coachMessage(job) {
  return { message: { messageId: job.message_id, contextId: job.context_id, role: 'ROLE_USER', parts: [{ text: job.source_text }] },
    configuration: { acceptedOutputModes: ['application/json'], returnImmediately: true } };
}

export function validatedDraft(parts, job) {
  if (parts?.length !== 1 || parts[0]?.mediaType !== 'application/json') return null;
  const data = parts[0].data;
  if (!data || data.schema !== resultSchema || data.sourceMessageId !== job.message_id) return null;
  const draft = {};
  for (const [field, limit] of Object.entries({ evidence: 600, issue: 600, title: 300, criterion: 600 })) {
    if (typeof data[field] !== 'string') return null;
    const text = data[field].trim();
    if (!text || text.length > limit) return null;
    draft[field] = text;
  }
  return job.source_text.includes(draft.evidence) ? draft : null;
}
