import { reactTool } from './react.js';
import { sendPictureTool } from './send-picture.js';
import { sendFileTool } from './send-file.js';
import { sendPdfTool } from './send-pdf.js';
import { recallTool } from './recall.js';
import { livePriceTool } from './live-price.js';
import { webSearchTool } from './web-search.js';
import { readMailCalendarTool } from './read-mail-calendar.js';
import { myAppsTool } from './my-apps.js';
import { connectAppTool } from './connect-app.js';
import { useAppTool } from './use-app.js';
import { saveSkillTool } from './save-skill.js';
import { forgetSkillTool } from './forget-skill.js';
import { useSkillTool } from './use-skill.js';
import { askChoiceTool } from './ask-choice.js';
import { sayTool } from './say.js';
import { thinkMoreTool } from './think-more.js';
import { stopJobTool } from './stop-job.js';
import { reminderTool } from './reminder.js';
import { setReminderTool } from './set-reminder.js';
import { memoryTool } from './memory.js';
import { rememberTool } from './remember.js';
import { forgetTool } from './forget.js';
import { bringBackEraseTool } from './bring-back-erase.js';
import { cancelReminderTool } from './cancel-reminder.js';
import { setBriefTool } from './set-brief.js';
import { briefTool } from './brief.js';
import { priceAlertTool } from './price-alert.js';
import { setTrapTool } from './set-trap.js';
import { cancelTrapTool } from './cancel-trap.js';
import { setNewsTool } from './set-news.js';
import { watchTool } from './watch.js';
import { stopWatchTool } from './stop-watch.js';
import { saveLoginTool } from './save-login.js';
import { runErrandTool } from './run-errand.js';
import { followUpTool } from './follow-up.js';
import { workNoteTool } from './work-note.js';
import { proposeTool } from './propose.js';
import type { Tool } from '../tool-run.js';

/** Every tool the brain can call, by its name. Its words for the brain are in src/agent/hands-tools.ts; a name that is not here is refused. */
export const TOOLS: ReadonlyMap<string, Tool> = new Map<string, Tool>([
  ['react', reactTool],
  ['send_picture', sendPictureTool],
  ['send_file', sendFileTool],
  ['send_pdf', sendPdfTool],
  ['recall', recallTool],
  ['live_price', livePriceTool],
  ['web_search', webSearchTool],
  ['read_mail', readMailCalendarTool],
  ['read_calendar', readMailCalendarTool],
  ['my_apps', myAppsTool],
  ['connect_app', connectAppTool],
  ['use_app', useAppTool],
  ['save_skill', saveSkillTool],
  ['forget_skill', forgetSkillTool],
  ['use_skill', useSkillTool],
  ['ask_choice', askChoiceTool],
  ['say', sayTool],
  ['think_deeper', thinkMoreTool],
  ['think_hard', thinkMoreTool],
  ['stop_job', stopJobTool],
  ['reminder', reminderTool],
  ['set_reminder', setReminderTool],
  ['memory', memoryTool],
  ['remember', rememberTool],
  ['forget', forgetTool],
  ['bring_back', bringBackEraseTool],
  ['erase', bringBackEraseTool],
  ['cancel_reminder', cancelReminderTool],
  ['brief', briefTool],
  ['set_brief', setBriefTool],
  ['price_alert', priceAlertTool],
  ['set_trap', setTrapTool],
  ['cancel_trap', cancelTrapTool],
  ['set_news', setNewsTool],
  ['watch', watchTool],
  ['stop_watch', stopWatchTool],
  ['save_login', saveLoginTool],
  ['run_errand', runErrandTool],
  ['follow_up', followUpTool],
  ['work_note', workNoteTool],
  ['propose_mail', proposeTool],
  ['propose_event', proposeTool],
]);
