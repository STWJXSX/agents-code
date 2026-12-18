import type { Dict } from '../../lib/i18n.svelte';

const d: Dict = {
  // Header
  'Close split view': 'Cerrar vista dividida',
  'Split chat': 'Dividir chat',
  'Conversations (search and history)': 'Conversaciones (buscar e historial)',
  'New conversation': 'Nueva conversación',
  '{n} task running': '{n} tarea en curso',
  '{n} tasks running': '{n} tareas en curso',
  'Running tasks': 'Tareas en curso',
  'Open the conversation': 'Abrir la conversación',
  '{provider} subagent': 'Subagente de {provider}',
  '{provider} · background': '{provider} · segundo plano',
  'in “{title}”': 'en «{title}»',
  'Stop {title}': 'Detener {title}',

  // ChatPane
  'Primary chat': 'Chat principal',
  'Second chat': 'Segundo chat',
  'Archived conversation · Gemini 2': 'Conversación archivada · Gemini 2',
  '{provider} reached a usage limit. You can switch AI below and send your next message.': '{provider} alcanzó un límite de uso. Puedes cambiar de IA abajo y enviar tu siguiente mensaje.',
  'Send your next message to continue this conversation.': 'Envía tu siguiente mensaje para continuar esta conversación.',

  // HistoryPanel
  'Today': 'Hoy',
  'Yesterday': 'Ayer',
  'This week': 'Esta semana',
  'This month': 'Este mes',
  'Older': 'Anteriores',
  'All AIs': 'Todas las IAs',
  '{n} AIs': '{n} IAs',
  'This project': 'Este proyecto',
  'All projects': 'Todos los proyectos',
  'Any date': 'Cualquier fecha',
  'Last 7 days': 'Últimos 7 días',
  'Last 30 days': 'Últimos 30 días',
  'Search conversations…': 'Buscar conversaciones…',
  'Search conversations': 'Buscar conversaciones',
  'Clear search': 'Limpiar búsqueda',
  'Favorites only': 'Solo favoritos',
  'Conversations': 'Conversaciones',
  'Nothing matches these filters.': 'Nada coincide con estos filtros.',
  'No conversations in this project yet.': 'Aún no hay conversaciones en este proyecto.',
  'Delete?': '¿Eliminar?',
  'Yes': 'Sí',
  'No': 'No',
  'Rename': 'Renombrar',
  'Delete': 'Eliminar',
  'Remove from favorites': 'Quitar de favoritos',
  'Add to favorites': 'Añadir a favoritos',

  // Chat
  'Conversation': 'Conversación',
  'What are we working on?': '¿En qué estamos trabajando?',
  '{provider} is not installed.': '{provider} no está instalado.',
  'Install in a terminal': 'Instalar en un terminal',
  'Working…': 'Trabajando…',

  // UserBubble
  'Edit message': 'Editar mensaje',
  'Attached image': 'Imagen adjunta',
  'Edit message text': 'Editar texto del mensaje',
  'Starts a new chat from this message. The original stays in History.': 'Inicia un nuevo chat desde este mensaje. El original se queda en el historial.',
  'Cancel': 'Cancelar',
  'Save and send': 'Guardar y enviar',
  'Show less': 'Mostrar menos',
  'Show more': 'Mostrar más',

  // Thinking
  'Thinking…': 'Razonando…',

  // ToolLine
  'Open in editor': 'Abrir en el editor',
  'Error': 'Error',
  'Output': 'Salida',

  // PermissionCard
  'Allowed': 'Permitido',
  'Always allowed': 'Permitido siempre',
  'Denied': 'Denegado',
  'Cancelled': 'Cancelado',
  'Permission request': 'Solicitud de permiso',
  'Plan ready for review': 'Plan listo para revisar',
  'Approve plan': 'Aprobar plan',
  'Allow': 'Permitir',
  "Don't ask again for this in this session": 'No volver a preguntar por esto en esta sesión',
  'Always allow': 'Permitir siempre',
  'Keep planning': 'Seguir planificando',
  'Deny': 'Denegar',
  'plan': 'plan',

  // QuestionCard
  'Question from the AI': 'Pregunta de la IA',
  'Other answer…': 'Otra respuesta…',
  'Answer': 'Responder',
  'Skip': 'Omitir',
  'Question not answered': 'Pregunta sin responder',

  // SubagentCard
  'Working': 'Trabajando',
  'Done': 'Hecho',
  'Failed': 'Fallido',
  'Stopped': 'Detenido',
  'background': 'segundo plano',
  "Open the subagent's conversation": 'Abrir la conversación del subagente',
  'Open': 'Abrir',
  'Instruction for this subagent…': 'Instrucción para este subagente…',
  'This goes to the main agent…': 'Esto va al agente principal…',
  'Send correction': 'Enviar corrección',
  'Correct…': 'Corregir…',
  'Stop this subagent': 'Detener este subagente',

  // Notice
  'Leave Plan mode and ask the AI to implement the plan': 'Salir del modo Plan y pedir a la IA que implemente el plan',
  'Implement plan': 'Implementar plan',

  // DiffView
  'Changes to {path}': 'Cambios en {path}',
  'Changes': 'Cambios',

  // Markdown
  'Copy': 'Copiar',
  'Copied': 'Copiado',
  'Copy code': 'Copiar código',

  // ChangesBar
  'ADDED': 'AÑADIDO',
  'MODIFIED': 'MODIFICADO',
  'DELETED': 'ELIMINADO',
  '{n} file': '{n} archivo',
  '{n} files': '{n} archivos',
  'Undo all': 'Deshacer todo',
  'Keep all': 'Conservar todo',
  'Revert all AI file changes in this conversation': 'Revertir todos los cambios de la IA en esta conversación',
  'Keep all changes and clear this list': 'Conservar todos los cambios y limpiar esta lista',
  'View diff: {path}': 'Ver diferencias: {path}',
  'Open diff': 'Abrir diferencias',
  'Undo change': 'Deshacer cambio',
  'Keep change': 'Conservar cambio',
};

export default d;
