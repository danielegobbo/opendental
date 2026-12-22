import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AccountPriceChangedError, ProcedureCatalogError } from '../account/store.mjs';
import { AllocationError } from '../account/allocations.mjs';
import { AccountEntryError } from '../account/store.mjs';
import { StudioError } from '../studio/store.mjs';
import { TaskError } from '../tasks/error.mjs';
import { createTaskRoutes } from '../tasks/routes.mjs';
import { IntercomError } from '../intercom/store.mjs';
import { createTimeclockRoutes } from '../timeclock/routes.mjs';
import { TimeclockError } from '../timeclock/store.mjs';
import { BillingError } from '../billing/store.mjs';
import { createBillingRoutes } from '../billing/routes.mjs';
import { DepositError } from '../deposits/store.mjs';
import { createDepositRoutes } from '../deposits/routes.mjs';
import { InventoryError } from '../inventory/store.mjs';
import { createInventoryRoutes } from '../inventory/routes.mjs';
import { createMailRoutes } from '../communications/mail-routes.mjs';
import { applyRequestedRestore, BackupError, createBackupService } from '../maintenance/copies.mjs';
import { createBackupRoutes } from '../maintenance/routes.mjs';
import { createInsuranceRoutes } from '../insurance/routes.mjs';
import { PlannedVisitError, plannedFields } from './planned-visits.mjs';
import { PatientNoteError } from './patient-notes.mjs';
import { OrthoChartError } from '../clinical/ortho-chart.mjs';
import { DefinitionError } from '../studio/definitions.mjs';
import { renderTemplate, templatePlaceholders, TemplateError } from '../recalls/templates.mjs';
import { auditDrawings } from '../documents/annotations.mjs';
import { MountError } from '../documents/mounts.mjs';
import { maxUploadBytes } from '../documents/store.mjs';
import { CaptureError } from '../documents/captures.mjs';
import { createCaptureRoutes } from '../documents/capture-routes.mjs';
import { captureDevicesFromEnv, startCaptureDevices } from '../documents/devices.mjs';
import { ApiTokenError } from '../auth/api-tokens.mjs';
import { AccessError } from '../auth/access.mjs';
import { createAccessRoutes } from '../auth/routes.mjs';
import { addDays, dayRange, localDate, today as studioToday } from './public/studio-zone.mjs';
import { PaymentPlanError } from '../account/payment-plans.mjs';
import { InvoiceError } from '../account/invoices.mjs';
import {
  FatturaPaError, documentNumber, fatturaPaFilename, fatturaPaXml, requireStudio, studioFromEnv, transmissionSequence,
} from '../account/fatturapa.mjs';
import { createLocalAuth, readAccounts } from '../auth/local.mjs';
import { createOidcAuth } from '../auth/oidc.mjs';
import { AuthHttpError, idleTimeoutFrom } from '../auth/session.mjs';
import { agendaAvailabilityPath, agendaViewsPath, agendaWaitlistPath, apiRule, missingPermission, permissionsFor, procedureCatalogPath, procedureHistoryPath } from '../auth/permissions.mjs';
import { normalizeLocale, renderLocalizedPage, requestLocale, translate, translateError } from './public/i18n.mjs';
import { createAgendaStore } from './store.mjs';
import { AvailabilityError } from './availability.mjs';
import { monthDates, monthSummary } from './month.mjs';
import { createReminderSender } from './reminders.mjs';
import { CommunicationError } from '../communications/settings.mjs';
import { availableChannels, createEmailGateway, createSmsGateway } from '../communications/gateways.mjs';
import { createCommunicationRoutes, runCommunications } from '../communications/routes.mjs';
import { normalizeAddress } from '../communications/address.mjs';
import { PatientError } from '../patients/registry.mjs';
import { patientFieldLocations } from '../patients/fields.mjs';
import { ClaimError } from '../insurance/store.mjs';
import { AllergyWarning } from '../clinical/prescriptions.mjs';
import { drugsCsv } from '../clinical/drugs.mjs';
import { ClinicalProcedureError } from '../clinical/store.mjs';
import { ExchangeError } from '../exchange/store.mjs';
import { planCampaign } from '../recalls/campaign.mjs';
import { renderLetter, textPdf } from '../documents/letters.mjs';
import { fhirBundle, hl7Adt, hl7Siu, icalendar, parseCsv, patientsCsv, patientsFromFhir, patientsFromHl7 } from '../exchange/formats.mjs';
import { analyticsCsv } from '../reports/analytics.mjs';
import { readDefinition, ReportBuilderError, reportRowLimit } from '../reports/builder.mjs';
import { TreatmentWorkflowError } from './treatment-workflow.mjs';
import { quoteLines, quoteText } from '../treatment/quote.mjs';
import { actorContext } from './history.mjs';
import { FeeScheduleError } from '../account/fee-schedules.mjs';
import { FinancialNoteError } from '../account/family.mjs';
import { AccountToolError } from '../account/tools.mjs';
import { OrthoCaseError } from '../account/ortho-cases.mjs';
import { odontogramOverlay, plansAt, problemsAt, proceduresAt } from '../clinical/odontogram.mjs';
import { ProgramLinkError, parseAllowedSchemes, programLinkKinds, programLinkLocations, programLinkPlaceholders } from '../interop/program-links.mjs';
import { Hl7Error, hl7States } from '../interop/hl7-interface.mjs';
import { auditCategoryLabel, isAuditCategory } from '../audit/categories.mjs';
import { createMllpListener, sendMllp } from '../interop/mllp.mjs';
import { fhirBase, handleFhir } from '../interop/fhir.mjs';

const bindAddress = '127.0.0.1';
const staticFiles = new Map([
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/login', ['login.html', 'text/html; charset=utf-8']],
  ['/i18n.mjs', ['i18n.mjs', 'text/javascript; charset=utf-8']],
  ['/messages-pt.mjs', ['messages-pt.mjs', 'text/javascript; charset=utf-8']],
  ['/login-local.mjs', ['login-local.mjs', 'text/javascript; charset=utf-8']],
  ['/profile', ['profile.html', 'text/html; charset=utf-8']],
  ['/profile.mjs', ['profile.mjs', 'text/javascript; charset=utf-8']],
  ['/users.mjs', ['users.mjs', 'text/javascript; charset=utf-8']],
  ['/access.mjs', ['access.mjs', 'text/javascript; charset=utf-8']],
  ['/access.css', ['access.css', 'text/css; charset=utf-8']],
  ['/agenda.css', ['agenda.css', 'text/css; charset=utf-8']],
  ['/agenda.mjs', ['agenda.mjs', 'text/javascript; charset=utf-8']],
  ['/definitions.mjs', ['definitions.mjs', 'text/javascript; charset=utf-8']],
  ['/studio-tables.mjs', ['studio-tables.mjs', 'text/javascript; charset=utf-8']],
  ['/agenda-settings-table.mjs', ['agenda-settings-table.mjs', 'text/javascript; charset=utf-8']],
  ['/appointment-history.mjs', ['appointment-history.mjs', 'text/javascript; charset=utf-8']],
  ['/agenda-grid.mjs', ['agenda-grid.mjs', 'text/javascript; charset=utf-8']],
  ['/agenda-free.mjs', ['agenda-free.mjs', 'text/javascript; charset=utf-8']],
  ['/agenda-lab.mjs', ['agenda-lab.mjs', 'text/javascript; charset=utf-8']],
  ['/agenda-custom-fields.mjs', ['agenda-custom-fields.mjs', 'text/javascript; charset=utf-8']],
  ['/agenda-grid-move.mjs', ['agenda-grid-move.mjs', 'text/javascript; charset=utf-8']],
  ['/agenda-pinboard.mjs', ['agenda-pinboard.mjs', 'text/javascript; charset=utf-8']],
  ['/agenda-print.mjs', ['agenda-print.mjs', 'text/javascript; charset=utf-8']],
  ['/agenda-month.mjs', ['agenda-month.mjs', 'text/javascript; charset=utf-8']],
  ['/agenda-production.mjs', ['agenda-production.mjs', 'text/javascript; charset=utf-8']],
  ['/agenda-contact.mjs', ['agenda-contact.mjs', 'text/javascript; charset=utf-8']],
  ['/agenda-tasks.mjs', ['agenda-tasks.mjs', 'text/javascript; charset=utf-8']],
  ['/task-detail.mjs', ['task-detail.mjs', 'text/javascript; charset=utf-8']],
  ['/task-fields.mjs', ['task-fields.mjs', 'text/javascript; charset=utf-8']],
  ['/staff-messages.mjs', ['staff-messages.mjs', 'text/javascript; charset=utf-8']],
  ['/timeclock.mjs', ['timeclock.mjs', 'text/javascript; charset=utf-8']],
  ['/timeclock-staff.mjs', ['timeclock-staff.mjs', 'text/javascript; charset=utf-8']],
  ['/timeclock.css', ['timeclock.css', 'text/css; charset=utf-8']],
  ['/staff-alerts.mjs', ['staff-alerts.mjs', 'text/javascript; charset=utf-8']],
  ['/agenda-staff.mjs', ['agenda-staff.mjs', 'text/javascript; charset=utf-8']],
  ['/ortho-chart.mjs', ['ortho-chart.mjs', 'text/javascript; charset=utf-8']],
  ['/agenda-confirmations.mjs', ['agenda-confirmations.mjs', 'text/javascript; charset=utf-8']],
  ['/agenda-conflicts.mjs', ['agenda-conflicts.mjs', 'text/javascript; charset=utf-8']],
  ['/agenda-availability.mjs', ['agenda-availability.mjs', 'text/javascript; charset=utf-8']],
  ['/agenda-planning.mjs', ['agenda-planning.mjs', 'text/javascript; charset=utf-8']],
  ['/studio-zone.mjs', ['studio-zone.mjs', 'text/javascript; charset=utf-8']],
  ['/agenda-views.mjs', ['agenda-views.mjs', 'text/javascript; charset=utf-8']],
  ['/confirm-appointment', ['reminder-confirm.html', 'text/html; charset=utf-8']],
  ['/book', ['booking.html', 'text/html; charset=utf-8']],
  ['/booking.mjs', ['booking.mjs', 'text/javascript; charset=utf-8']],
  ['/offer', ['offer.html', 'text/html; charset=utf-8']],
  ['/offer.mjs', ['offer.mjs', 'text/javascript; charset=utf-8']],
  ['/checkin', ['checkin.html', 'text/html; charset=utf-8']],
  ['/checkin.mjs', ['checkin.mjs', 'text/javascript; charset=utf-8']],
  ['/qr-code.mjs', ['qr-code.mjs', 'text/javascript; charset=utf-8']],
  ['/agenda-checkin.mjs', ['agenda-checkin.mjs', 'text/javascript; charset=utf-8']],
  ['/communications.mjs', ['communications.mjs', 'text/javascript; charset=utf-8']],
  ['/communications.css', ['communications.css', 'text/css; charset=utf-8']],
  ['/reminder-confirm.mjs', ['reminder-confirm.mjs', 'text/javascript; charset=utf-8']],
  ['/appointment-treatment.mjs', ['appointment-treatment.mjs', 'text/javascript; charset=utf-8']],
  ['/agenda-insurance.mjs', ['agenda-insurance.mjs', 'text/javascript; charset=utf-8']],
  ['/agenda-grid.css', ['agenda-grid.css', 'text/css; charset=utf-8']],
  ['/patients.mjs', ['patients.mjs', 'text/javascript; charset=utf-8']],
  ['/patient-relationships.mjs', ['patient-relationships.mjs', 'text/javascript; charset=utf-8']],
  ['/patient-alerts.mjs', ['patient-alerts.mjs', 'text/javascript; charset=utf-8']],
  ['/patient-extras.mjs', ['patient-extras.mjs', 'text/javascript; charset=utf-8']],
  ['/patient-tables.mjs', ['patient-tables.mjs', 'text/javascript; charset=utf-8']],
  ['/patient-family-links.mjs', ['patient-family-links.mjs', 'text/javascript; charset=utf-8']],
  ['/patient-fields.mjs', ['patient-fields.mjs', 'text/javascript; charset=utf-8']],
  ['/clinical.mjs', ['clinical.mjs', 'text/javascript; charset=utf-8']],
  ['/clinical-note-templates.mjs', ['clinical-note-templates.mjs', 'text/javascript; charset=utf-8']],
  ['/clinical.css', ['clinical.css', 'text/css; charset=utf-8']],
  ['/clinical-records.mjs', ['clinical-records.mjs', 'text/javascript; charset=utf-8']],
  ['/clinical-laboratory.mjs', ['clinical-laboratory.mjs', 'text/javascript; charset=utf-8']],
  ['/clinical-log.mjs', ['clinical-log.mjs', 'text/javascript; charset=utf-8']],
  ['/clinical-log-filter.mjs', ['clinical-log-filter.mjs', 'text/javascript; charset=utf-8']],
  ['/clinical-summary.mjs', ['clinical-summary.mjs', 'text/javascript; charset=utf-8']],
  ['/clinical-exam-sheets.mjs', ['clinical-exam-sheets.mjs', 'text/javascript; charset=utf-8']],
  ['/clinical-tooth-tools.mjs', ['clinical-tooth-tools.mjs', 'text/javascript; charset=utf-8']],
  ['/odontogram-chart.mjs', ['odontogram-chart.mjs', 'text/javascript; charset=utf-8']],
  ['/clinical-procedures.mjs', ['clinical-procedures.mjs', 'text/javascript; charset=utf-8']],
  ['/treatment.mjs', ['treatment.mjs', 'text/javascript; charset=utf-8']],
  ['/session-idle.mjs', ['session-idle.mjs', 'text/javascript; charset=utf-8']],
  ['/treatment.css', ['treatment.css', 'text/css; charset=utf-8']],
  ['/procedure-tables.mjs', ['procedure-tables.mjs', 'text/javascript; charset=utf-8']],
  ['/procedure-tables.css', ['procedure-tables.css', 'text/css; charset=utf-8']],
  ['/account.mjs', ['account.mjs', 'text/javascript; charset=utf-8']],
  ['/account-billing.mjs', ['account-billing.mjs', 'text/javascript; charset=utf-8']],
  ['/account-deposits.mjs', ['account-deposits.mjs', 'text/javascript; charset=utf-8']],
  ['/mail.mjs', ['mail.mjs', 'text/javascript; charset=utf-8']],
  ['/mail-compose.mjs', ['mail-compose.mjs', 'text/javascript; charset=utf-8']],
  ['/mail-settings.mjs', ['mail-settings.mjs', 'text/javascript; charset=utf-8']],
  ['/mail.css', ['mail.css', 'text/css; charset=utf-8']],
  ['/backups.mjs', ['backups.mjs', 'text/javascript; charset=utf-8']],
  ['/inventory.mjs', ['inventory.mjs', 'text/javascript; charset=utf-8']],
  ['/inventory-form.mjs', ['inventory-form.mjs', 'text/javascript; charset=utf-8']],
  ['/inventory-orders.mjs', ['inventory-orders.mjs', 'text/javascript; charset=utf-8']],
  ['/inventory-equipment.mjs', ['inventory-equipment.mjs', 'text/javascript; charset=utf-8']],
  ['/inventory.css', ['inventory.css', 'text/css; charset=utf-8']],
  ['/insurance-worklist.mjs', ['insurance-worklist.mjs', 'text/javascript; charset=utf-8']],
  ['/insurance-payments.mjs', ['insurance-payments.mjs', 'text/javascript; charset=utf-8']],
  ['/list-tools.mjs', ['list-tools.mjs', 'text/javascript; charset=utf-8']],
  ['/account-billing.css', ['account-billing.css', 'text/css; charset=utf-8']],
  ['/account-operations.mjs', ['account-operations.mjs', 'text/javascript; charset=utf-8']],
  ['/account-entry-tools.mjs', ['account-entry-tools.mjs', 'text/javascript; charset=utf-8']],
  ['/account-ledger.mjs', ['account-ledger.mjs', 'text/javascript; charset=utf-8']],
  ['/account-ortho.mjs', ['account-ortho.mjs', 'text/javascript; charset=utf-8']],
  ['/account-tools.mjs', ['account-tools.mjs', 'text/javascript; charset=utf-8']],
  ['/account-family.mjs', ['account-family.mjs', 'text/javascript; charset=utf-8']],
  ['/account.css', ['account.css', 'text/css; charset=utf-8']],
  ['/document-forms-table.mjs', ['document-forms-table.mjs', 'text/javascript; charset=utf-8']],
  ['/document-files.mjs', ['document-files.mjs', 'text/javascript; charset=utf-8']],
  ['/document-output.mjs', ['document-output.mjs', 'text/javascript; charset=utf-8']],
  ['/document-details.mjs', ['document-details.mjs', 'text/javascript; charset=utf-8']],
  ['/documents.mjs', ['documents.mjs', 'text/javascript; charset=utf-8']],
  ['/mount-layouts.mjs', ['mount-layouts.mjs', 'text/javascript; charset=utf-8']],
  ['/mount-editor.mjs', ['mount-editor.mjs', 'text/javascript; charset=utf-8']],
  ['/mount-layouts-table.mjs', ['mount-layouts-table.mjs', 'text/javascript; charset=utf-8']],
  ['/mounts.mjs', ['mounts.mjs', 'text/javascript; charset=utf-8']],
  ['/image-drawing.mjs', ['image-drawing.mjs', 'text/javascript; charset=utf-8']],
  ['/image-view.mjs', ['image-view.mjs', 'text/javascript; charset=utf-8']],
  ['/image-settings-table.mjs', ['image-settings-table.mjs', 'text/javascript; charset=utf-8']],
  ['/captures.mjs', ['captures.mjs', 'text/javascript; charset=utf-8']],
  ['/acquisition.mjs', ['acquisition.mjs', 'text/javascript; charset=utf-8']],
  ['/document-thumbnails.mjs', ['document-thumbnails.mjs', 'text/javascript; charset=utf-8']],
  ['/image-windows.mjs', ['image-windows.mjs', 'text/javascript; charset=utf-8']],
  ['/image-window.mjs', ['image-window.mjs', 'text/javascript; charset=utf-8']],
  ['/image-pdf.mjs', ['image-pdf.mjs', 'text/javascript; charset=utf-8']],
  ['/imaging-devices-table.mjs', ['imaging-devices-table.mjs', 'text/javascript; charset=utf-8']],
  ['/image-window', ['image-window.html', 'text/html; charset=utf-8']],
  ['/documents.css', ['documents.css', 'text/css; charset=utf-8']],
  ['/recalls.mjs', ['recalls.mjs', 'text/javascript; charset=utf-8']],
  ['/recalls.css', ['recalls.css', 'text/css; charset=utf-8']],
  ['/insurance.mjs', ['insurance.mjs', 'text/javascript; charset=utf-8']],
  ['/insurance-plans.mjs', ['insurance-plans.mjs', 'text/javascript; charset=utf-8']],
  ['/insurance.css', ['insurance.css', 'text/css; charset=utf-8']],
  ['/reports.mjs', ['reports.mjs', 'text/javascript; charset=utf-8']],
  ['/reports.css', ['reports.css', 'text/css; charset=utf-8']],
  ['/exchange.mjs', ['exchange.mjs', 'text/javascript; charset=utf-8']],
  ['/hl7-interface.mjs', ['hl7-interface.mjs', 'text/javascript; charset=utf-8']],
  ['/drug-tables.mjs', ['drug-tables.mjs', 'text/javascript; charset=utf-8']],
  ['/report-builder.mjs', ['report-builder.mjs', 'text/javascript; charset=utf-8']],
  ['/program-links.mjs', ['program-links.mjs', 'text/javascript; charset=utf-8']],
]);
const uuid = '[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}';
const patientPath = new RegExp('^/api/patients/(' + uuid + ')$');
const patientPhotoPath = new RegExp('^/api/patients/(' + uuid + ')/photo$');
const patientStatusPath = new RegExp('^/api/patients/(' + uuid + ')/registration-status$');
const patientDuplicatesPath = new RegExp('^/api/patients/(' + uuid + ')/duplicates$');
const patientMergePath = new RegExp('^/api/patients/(' + uuid + ')/merge$');
const patientHouseholdPath = new RegExp('^/api/patients/(' + uuid + ')/household$');
// Campi aggiuntivi compilati per un luogo (Contabilità, Piano di cura, foglio dell'appuntamento).
function filledFields(store, patientId, location) {
  return store.patientFields.forPatient(patientId, { location }).filter(field => field.value !== null)
    .map(({ name, type, value }) => ({ name, type, value }));
}

// Campi obbligatori (Tabelle › Campi obbligatori): alla registrazione tutti, nella modifica quelli inviati dal modulo.
// Le altre scritture sull'anagrafica (nucleo, cloni, importazione) non li richiedono, come nel desktop.
function requireFilled(store, body, before = null) {
  if (!body || typeof body !== 'object') return;
  const missing = store.patientFields.required.missing({ ...before, ...body })
    .filter(field => !before || Object.hasOwn(body, field));
  if (missing.length) throw new HttpError(400, 'Compila i campi obbligatori indicati.', { missing });
}

// Super famiglia con il saldo netto di ogni nucleo e il totale dei nuclei inclusi nell'estratto conto.
function superFamilyView(store, group) {
  if (!group) return null;
  let netCents = 0n;
  const families = group.families.map(family => {
    const account = store.householdAccount(family.contactId);
    if (family.billing && account) netCents += BigInt(account.netCents);
    return { ...family, netCents: account?.netCents ?? '0' };
  });
  return { ...group, families, billingNetCents: String(netCents) };
}
const patientFieldsPath = new RegExp('^/api/patients/(' + uuid + ')/fields$');
const patientClonesPath = new RegExp('^/api/patients/(' + uuid + ')/clones(?:/(sync|' + uuid + '))?$');
const patientSuperFamilyPath = new RegExp('^/api/patients/(' + uuid + ')/super-family$');
const patientHouseholdToolPath = new RegExp('^/api/patients/(' + uuid + ')/household/(members|share|guardians)$');
const lettersPath = new RegExp('^/api/patients/(' + uuid + ')/letters$');
const patientAlertsPath = new RegExp('^/api/patients/(' + uuid + ')/alerts(?:/(' + uuid + '))?$');
const patientRelationshipPath = new RegExp('^/api/patients/(' + uuid + ')/relationships(?:/(' + uuid + '))?$');
const patientReferralPath = new RegExp('^/api/patients/(' + uuid + ')/referrals(?:/(' + uuid + ')(/slip)?)?$');
const patientDiscountPath = new RegExp('^/api/patients/(' + uuid + ')/discount-plans(?:/(' + uuid + '))?$');
const patientDeletionPath = new RegExp('^/api/patients/(' + uuid + ')/deletion$');
const patientModulePath = new RegExp('^/api/patients/(' + uuid + ')/(treatment|account)$');
const documentsPath = new RegExp('^/api/patients/(' + uuid + ')/documents(?:/(' + uuid + '))?$');
const documentPartPath = new RegExp('^/api/patients/(' + uuid + ')/documents/(mounts/)?(' + uuid + ')/(move|signature|history)$');
const documentFormsPath = new RegExp('^/api/patients/(' + uuid + ')/documents/forms$');
const studioFormsPath = new RegExp('^/api/tables/document-forms(?:/(' + uuid + '))?$');
const consentsPath = new RegExp('^/api/patients/(' + uuid + ')/documents/consents$');
const treatmentTemplatesPath = new RegExp('^/api/treatment/templates(?:/(' + uuid + '))?$');
const configurableTemplatesPath = new RegExp('^/api/tables/(document|prescription)-templates(?:/(' + uuid + '))?$');
const mountsPath = new RegExp('^/api/patients/(' + uuid + ')/documents/mounts(?:/(' + uuid + '))?$');
const documentExtensions = new Map([
  ['application/pdf', '.pdf'],
  ['image/png', '.png'],
  ['image/jpeg', '.jpg'],
  ['image/webp', '.webp'],
  ['image/tiff', '.tif'],
  ['application/dicom', '.dcm'],
  ['application/vnd.openxmlformats-officedocument.wordprocessingml.document', '.docx'],
  ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', '.xlsx'],
  ['application/msword', '.doc'],
  ['application/vnd.ms-excel', '.xls'],
]);
const recallPath = new RegExp('^/api/patients/(' + uuid + ')/(?:recalls(?:/(' + uuid + '))?|(communications))$');
const insurancePath = new RegExp('^/api/patients/(' + uuid + ')/insurance(?:/(estimate|coordinated-estimate|' + uuid + '))?$');
const insuranceClaimsPath = new RegExp('^/api/patients/(' + uuid + ')/insurance/claims(?:/(' + uuid + '))?$');
const preauthsPath = new RegExp('^/api/patients/(' + uuid + ')/insurance/preauths(?:/(' + uuid + '))?$');
const exchangePath = new RegExp('^/api/patients/(' + uuid + ')/exchange[.]json$');
const fhirPath = new RegExp('^/api/patients/(' + uuid + ')/exchange[.](fhir[.]json|hl7)$');
const patientImportPath = /^\/api\/exchange\/patients\/(preview|import)$/;
const exchangeImportPath = new RegExp('^/api/patients/(' + uuid + ')/exchange/(preview|import)$');
const toothHistoryPath = new RegExp('^/api/patients/(' + uuid + ')/clinical/teeth/([0-9]{2})/history$');
const clinicalPath = new RegExp('^/api/patients/(' + uuid + ')/clinical(?:/(notes|teeth|procedures))?$');
const clinicalRecordsPath = new RegExp('^/api/patients/(' + uuid + ')/clinical/(perio|prescriptions|problems|medications)(?:/(' + uuid + '))?$');
const clinicalValidationPath = new RegExp('^/api/patients/(' + uuid + ')/clinical/notes/(' + uuid + ')/validation$');
const orthoChartPath = new RegExp('^/api/patients/(' + uuid + ')/ortho-chart(?:/(' + uuid + '))?$');
const orthoColumnsPath = new RegExp('^/api/tables/ortho-columns(?:/(' + uuid + '))?$');
const laboratoryPath = new RegExp('^/api/patients/(' + uuid + ')/clinical/laboratory(?:/(' + uuid + '))?$');
const clinicalNoteTemplatesPath = new RegExp('^/api/clinical/note-templates(?:/(' + uuid + '))?$');
const chartViewsPath = new RegExp('^/api/clinical/chart-views(?:/(' + uuid + '))?$');
const toothChartPath = new RegExp('^/api/patients/(' + uuid + ')/clinical/(layout|odontogram|marks)(?:/(' + uuid + '))?$');
const procedureLinksPath = new RegExp('^/api/patients/(' + uuid + ')/clinical/procedure-links$');
const examTemplatesPath = new RegExp('^/api/clinical/exam-templates(?:/(' + uuid + '))?$');
const examSheetsPath = new RegExp('^/api/patients/(' + uuid + ')/clinical/exam-sheets(?:/(' + uuid + '))?$');
const clinicalSummaryPath = new RegExp('^/api/patients/(' + uuid + ')/clinical/summary$');
const timelinePath = new RegExp('^/api/patients/(' + uuid + ')/clinical/timeline$');
// Registro unico: ogni tipo di voce richiede la lettura del modulo da cui proviene.
const timelinePermissions = { appointment: 'agenda:read', contact: 'recalls:read', message: 'messages:read', task: 'tasks:read',
  laboratory: 'clinical:read', prescription: 'clinical:read', sheet: 'clinical:read' };
const clinicalWrites = new Map([
  ['PATCH:', 'updateProfile'],
  ['POST:notes', 'addNote'],
  ['PUT:teeth', 'setTooth'],
  ['POST:procedures', 'addProcedure'],
  ['PATCH:procedures', 'changeProcedures'],
]);
const reschedulePath = new RegExp('^/api/agenda/(' + uuid + ')/(reschedule|unscheduled-close)$');
const procedureVoidPath = new RegExp('^/api/patients/(' + uuid + ')/clinical/procedures/(' + uuid + ')$');
const appointmentPath = new RegExp('^/api/agenda/(' + uuid + ')$');
const appointmentHistoryPath = new RegExp('^/api/agenda/(' + uuid + ')/history$');
const routeSheetPath = new RegExp('^/api/agenda/(' + uuid + ')/route-sheet$');
const appointmentConfirmationPath = new RegExp('^/api/agenda/(' + uuid + ')/confirmation$');
const appointmentReminderPath = new RegExp('^/api/agenda/(' + uuid + ')/reminder$');
const appointmentArrivalPath = new RegExp('^/api/agenda/(' + uuid + ')/arrival$');
const appointmentCheckinCodePath = new RegExp('^/api/agenda/(' + uuid + ')/checkin-code$');
const appointmentTreatmentPath = new RegExp('^/api/agenda/(' + uuid + ')/treatment(?:/(complete))?$');
const completedChargePath = new RegExp('^/api/patients/(' + uuid + ')/account/charge-completed$');
const accountAllocationsPath = new RegExp('^/api/patients/(' + uuid + ')/account/allocations$');
const accountReversePath = new RegExp('^/api/patients/(' + uuid + ')/account/entries/(' + uuid + ')/reverse$');
const accountStatementPath = new RegExp('^/api/patients/(' + uuid + ')/account/statement$');
const accountEntryPath = new RegExp('^/api/patients/(' + uuid + ')/account/entries/(' + uuid + ')(?:/(not-performed|history))?$');
const accountAdjustmentsPath = new RegExp('^/api/patients/(' + uuid + ')/account/adjustments$');
const orthoCasesPath = new RegExp('^/api/patients/(' + uuid + ')/account/ortho-cases(?:/(' + uuid + ')(/charges)?)?$');
const accountToolsPath = new RegExp('^/api/patients/(' + uuid + ')/account/(quick-charges|repeating-charges|payments|prepayments|walkout|statement-email)(?:/(' + uuid + '|post))?$');
const accountFamilyPath = new RegExp('^/api/patients/(' + uuid + ')/account/(transfers|financial-note|communications|super-family)$');
const householdPaymentPath = new RegExp('^/api/patients/(' + uuid + ')/account/household-payments(?:/(' + uuid + ')/reverse)?$');
const fatturaPaPath = new RegExp('^/api/patients/(' + uuid + ')/account/invoices/(' + uuid + ')/fatturapa[.]xml$');
const invoicesPath = new RegExp('^/api/patients/(' + uuid + ')/account/invoices(?:/(' + uuid + '))?$');
const paymentPlansPath = new RegExp('^/api/patients/(' + uuid + ')/account/payment-plans(?:/(' + uuid + '))?$');
const programLinkLaunchPath = new RegExp('^/api/patients/(' + uuid + ')/program-links/(' + uuid + ')/launch$');
const programLinkTablePath = new RegExp('^/api/tables/program-links(?:/(' + uuid + '))?$');
const hl7MessagePath = new RegExp('^/api/exchange/hl7/(' + uuid + ')(/resend)?$');
const recordId = new RegExp('^' + uuid + '$');
const maxBodyBytes = 8192;
const maxDrawingBytes = 512 * 1024;
const firstMinute = Date.UTC(2000, 0, 1) / 60_000;
const lastMinute = Date.UTC(2100, 0, 1) / 60_000;

class HttpError extends Error {
  constructor(status, message, details = {}) {
    super(message);
    this.status = status;
    this.details = details;
  }
}

function json(response, status, value) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  response.end(JSON.stringify(value));
}

async function readBody(request, byteLimit = maxBodyBytes) {
  if (request.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') {
    throw new HttpError(415, 'Il corpo della richiesta deve essere JSON.');
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > byteLimit) {
      request.resume();
      throw new HttpError(413, 'Richiesta troppo grande.');
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function parseBody(request, byteLimit = maxBodyBytes) {
  const raw = await readBody(request, byteLimit);
  let body;
  try {
    body = JSON.parse(raw.toString('utf8'));
  } catch {
    throw new HttpError(400, 'Richiesta JSON non valida.');
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new HttpError(400, 'La richiesta deve contenere un oggetto JSON.');
  }
  // Permessi che dipendono dal contenuto (tipo di movimento, data, azione): si controllano prima di consegnarlo.
  request.authorizeBody?.(body);
  return body;
}

function requestDate(input) {
  const ms = Date.parse(input + 'T00:00:00.000Z');
  const start = ms / 60_000;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input) || !Number.isFinite(start)
    || start < firstMinute || start >= lastMinute || new Date(ms).toISOString().slice(0, 10) !== input) {
    throw new HttpError(400, 'Data non valida.');
  }
  return { date: input, start, end: start + 24 * 60 };
}

// Giorno dell'agenda nel fuso dello studio: inizio e fine in minuti UTC.
function agendaDay(input, timeZone) {
  const { date } = requestDate(input ?? studioToday(timeZone));
  return { date, ...dayRange(date, timeZone) };
}

function upcomingConflicts(store) {
  const { timeZone } = store.studio.settings.get();
  const today = studioToday(timeZone);
  return store.conflicts.list({ start: dayRange(today, timeZone).start, end: dayRange(addDays(today, 29), timeZone).end }).length;
}

function placement(body, operatoryIds) {
  const { startMinute, operatoryId } = body;
  if (!Number.isSafeInteger(startMinute) || startMinute < firstMinute
    || startMinute >= lastMinute || !operatoryIds.includes(operatoryId)) {
    throw new HttpError(400, 'Controlla data, ora e poltrona.');
  }
  if (Object.hasOwn(body, 'providerId')) {
    const { providerId } = body;
    if (providerId !== null && (typeof providerId !== 'string' || !recordId.test(providerId))) {
      throw new HttpError(400, 'Operatore non disponibile.');
    }
    return { startMinute, operatoryId, providerId };
  }
  return { startMinute, operatoryId };
}

// La fascia deve stare nello stesso giorno dello studio; può terminare alla mezzanotte locale successiva.
function availabilityWindow(body, operatoryIds, timeZone, definitions) {
  const { kind, providerId = null, operatoryId = null, startMinute, endMinute, reason = '' } = body;
  let { blocking = true } = body;
  const operator = typeof providerId === 'string' && recordId.test(providerId) && operatoryId === null;
  const chair = operatoryIds.includes(operatoryId) && providerId === null;
  if ((kind !== 'shift' && kind !== 'block') || !(operator || (kind === 'block' && chair))
    || !Number.isSafeInteger(startMinute) || !Number.isSafeInteger(endMinute)
    || startMinute < firstMinute || endMinute > lastMinute || endMinute <= startMinute
    || localDate(startMinute, timeZone) !== localDate(endMinute - 1, timeZone)) {
    throw new HttpError(400, 'Scegli una risorsa e una fascia valida nello stesso giorno.');
  }
  if (typeof reason !== 'string' || reason.trim().length > 120 || /\p{Cc}/u.test(reason) || (kind === 'shift' && reason.trim())) {
    throw new HttpError(400, 'Il motivo del blocco può contenere fino a 120 caratteri.');
  }
  // Tipo di blocco dalle Definizioni: decide se la fascia impedisce le prenotazioni. Senza tipo vale il vecchio flag.
  let blockType = '';
  if (kind === 'block' && body.blockType !== undefined) {
    const type = typeof body.blockType === 'string' ? definitions.get('block-type', body.blockType) : null;
    if (!type?.active) throw new HttpError(400, 'Scegli un tipo di blocco valido.');
    blockType = type.id;
    blocking = type.noSchedule === true;
  }
  if (typeof blocking !== 'boolean' || (kind === 'shift' && !blocking)) {
    throw new HttpError(400, 'Scegli un tipo di blocco valido.');
  }
  if (kind === 'block' && !blockType) blockType = blocking ? 'blocking' : 'informative';
  return { kind, providerId, operatoryId, startMinute, endMinute, reason: reason.trim(), blocking: Number(blocking), blockType };
}

function availabilityVersion(version) {
  if (!Number.isSafeInteger(version) || version < 1) throw new HttpError(400, 'Versione della fascia non valida.');
  return version;
}

function registrationVersion(version) {
  if (!Number.isSafeInteger(version) || version < 1) throw new HttpError(400, 'Versione della scheda non valida.');
  return version;
}

function visitPattern(value) {
  if (typeof value !== 'string' || !/^[X/]{1,108}$/.test(value)) {
    throw new HttpError(400, 'Inserisci una durata valida, da 5 a 540 minuti.');
  }
  return value;
}

// Nota dell'appuntamento facoltativa: testo breve, a capo ammessi; stringa vuota la rimuove.
function appointmentNote(body) {
  if (!Object.hasOwn(body, 'note')) return {};
  const { note } = body;
  if (typeof note !== 'string' || note.trim().length > 500 || /[\u0000-\u0009\u000B-\u001F\u007F]/u.test(note)) {
    throw new HttpError(400, 'Nota dell’appuntamento: massimo 500 caratteri senza caratteri di controllo.');
  }
  return { note: note.trim() };
}

// Campi della scheda dell'appuntamento (fase 2 dell'Agenda): igienista, assistente, igiene, colore proprio,
// nuovo paziente, orario bloccato e ora di arrivo richiesta. Solo i campi presenti nella richiesta.
function appointmentDetails(body) {
  const details = {};
  for (const field of ['hygienistId', 'assistantId']) {
    if (!Object.hasOwn(body, field)) continue;
    const value = body[field];
    if (value !== null && (typeof value !== 'string' || !recordId.test(value))) throw new HttpError(400, 'Operatore non disponibile.');
    details[field] = value;
  }
  for (const field of ['isHygiene', 'isNewPatient', 'timeLocked']) {
    if (!Object.hasOwn(body, field)) continue;
    if (typeof body[field] !== 'boolean') throw new HttpError(400, 'Dati dell’appuntamento non validi.');
    details[field] = body[field];
  }
  if (Object.hasOwn(body, 'color')) {
    const { color } = body;
    if (color !== null && (typeof color !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(color))) {
      throw new HttpError(400, 'Il colore deve essere nel formato #RRGGBB.');
    }
    details.color = color && color.toLowerCase();
  }
  if (Object.hasOwn(body, 'requestedArrival')) {
    const { requestedArrival } = body;
    if (requestedArrival !== null && !Number.isSafeInteger(requestedArrival)) {
      throw new HttpError(400, 'L’ora di arrivo richiesta deve precedere l’inizio della visita, al massimo di 12 ore.');
    }
    details.requestedArrival = requestedArrival;
  }
  return details;
}

// Intestazione delle lettere dai dati dello studio, se compilati.
// Valori prima e dopo dei campi cambiati, per il dettaglio dell'audit (versioni escluse).
function fieldChanges(before, after) {
  if (!before || !after) return null;
  const changes = {};
  for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
    // Il nome del paziente non entra nel registro: la scheda è già indicata dal riferimento dell'evento.
    if (['version', 'updatedAt', 'patientName'].includes(key)) continue;
    const [was, now] = [before[key] ?? null, after[key] ?? null];
    const simple = value => value === null || ['string', 'number', 'boolean'].includes(typeof value);
    if (!simple(was) || !simple(now)) {
      if (JSON.stringify(was) !== JSON.stringify(now)) changes[key] = [JSON.stringify(was), JSON.stringify(now)];
    } else if (was !== now) changes[key] = [was, now];
  }
  return Object.keys(changes).length ? changes : null;
}

// Valori prima e dopo degli elementi di un elenco (movimenti, piani, coperture, voci delle Tabelle…).
// Con un solo elemento cambiato i campi restano semplici e «record» ne indica il riferimento; con più elementi
// ogni campo è preceduto dal riferimento. Oltre il limite dell'audit resta il numero dei campi non elencati.
const recordKey = item => item.id ?? (item.carrierCode && item.code ? item.carrierCode + ':' + item.code : item.code ?? item.tooth);
function listChanges(before, after) {
  const [was, now] = [before, after].map(list => new Map(list.map(item => [recordKey(item), item])));
  const changed = [];
  for (const key of new Set([...was.keys(), ...now.keys()])) {
    const changes = fieldChanges(was.get(key) ?? {}, now.get(key) ?? {});
    if (changes) changed.push([key, changes]);
  }
  if (!changed.length) return null;
  if (changed.length === 1) {
    const [[key, changes]] = changed;
    return { record: [was.has(key) ? key : null, now.has(key) ? key : null], ...changes };
  }
  const entries = changed.flatMap(([key, changes]) => Object.entries(changes).filter(([field]) => field !== 'id')
    .map(([field, values]) => [(recordId.test(key) ? key.slice(0, 8) : key) + '.' + field, values]));
  return Object.fromEntries(entries.length <= 40 ? entries : [['altriCampi', [null, entries.length - 39]], ...entries.slice(0, 39)]);
}

function letterClinic(profile) {
  const address = [profile.street, [profile.postalCode, profile.city].filter(Boolean).join(' '), profile.province && '(' + profile.province + ')']
    .filter(Boolean).join(' ');
  const contacts = [profile.phone, profile.email].filter(Boolean).join(' · ');
  return profile.name ? { clinic: [profile.name, address, contacts].filter(Boolean).join(' · ') } : {};
}

// Tipo di appuntamento facoltativo: deve esistere ed essere attivo; null lo rimuove.
function appointmentType(body, studio) {
  if (!Object.hasOwn(body, 'typeId')) return {};
  const { typeId } = body;
  if (typeId === null) return { typeId: null };
  const type = studio.appointmentTypes.get(typeId);
  if (!type || !type.active) throw new HttpError(400, 'Tipo di appuntamento non disponibile.');
  return { typeId };
}

// Nuova visita dalla struttura di un appuntamento: stesso paziente, tipo (se ancora attivo), pattern, nota, operatori,
// indicatori e colore; l'arrivo richiesto mantiene l'anticipo sull'inizio. L'orario bloccato non si copia.
// Il piano di cura segue la copia solo se è libero: un piano si collega a una sola visita aperta.
const copiedFields = ['providerId', 'hygienistId', 'assistantId', 'isHygiene', 'isNewPatient', 'color', 'note'];
function copiedAppointment(body, store, permissions) {
  const { copyOf } = body;
  if (typeof copyOf !== 'string' || !recordId.test(copyOf)) throw new HttpError(400, 'Appuntamento da copiare non valido.');
  if (Object.keys(body).some(key => !['copyOf', 'operatoryId', 'startMinute'].includes(key))) {
    throw new HttpError(400, 'La copia indica solo poltrona e ora: il resto viene dall’appuntamento di origine.');
  }
  const source = store.get(copyOf);
  if (!source?.patientId) throw new HttpError(404, 'Appuntamento da copiare non trovato.');
  const copied = { patientId: source.patientId, pattern: source.pattern, operatoryId: body.operatoryId, startMinute: body.startMinute };
  for (const field of copiedFields) if (source[field] !== undefined && source[field] !== null && source[field] !== '') copied[field] = source[field];
  const type = source.typeId && store.studio.appointmentTypes.get(source.typeId);
  if (type?.active) copied.typeId = source.typeId;
  if (Number.isSafeInteger(source.requestedArrival) && Number.isSafeInteger(body.startMinute)) {
    copied.requestedArrival = body.startMinute - (source.startMinute - source.requestedArrival);
  }
  const planId = store.workflow.detail(copyOf).planId;
  let planSkipped = false;
  if (planId) {
    const free = permissions.includes('workflow:write') && store.workflow.bookablePlanIds(source.patientId).includes(planId);
    if (free) copied.planId = planId;
    else planSkipped = true;
  }
  return { body: copied, planSkipped, sourceId: copyOf };
}

// Visita pianificata (E01): stessi campi di un nuovo appuntamento, senza giorno, ora e poltrona.
function plannedVisitFields(body, store) {
  const allowed = new Set(['patientId', 'planId', ...plannedFields]);
  if (Object.keys(body).some(key => !allowed.has(key))) throw new HttpError(400, 'Dati della visita pianificata non validi.');
  const patient = typeof body.patientId === 'string' && store.patients.get(body.patientId);
  if (!patient) throw new HttpError(400, 'Seleziona un paziente registrato.');
  if (body.planId !== undefined && (typeof body.planId !== 'string' || !recordId.test(body.planId))) {
    throw new HttpError(400, 'Identificativo del piano non valido.');
  }
  const { providerId = null } = body;
  if (providerId !== null && (typeof providerId !== 'string' || !recordId.test(providerId))) throw new HttpError(400, 'Operatore non disponibile.');
  const details = appointmentDetails(body);
  delete details.timeLocked;
  delete details.requestedArrival;
  if (Object.hasOwn(body, 'timeLocked') || Object.hasOwn(body, 'requestedArrival')) {
    throw new HttpError(400, 'Orario bloccato e arrivo richiesto si indicano alla prenotazione.');
  }
  return { patientId: patient.id, planId: body.planId ?? null, fields: {
    pattern: visitPattern(body.pattern), ...appointmentType(body, store.studio), ...appointmentNote(body), providerId, ...details,
  } };
}

// Prenotazione di una visita pianificata dal pinboard: poltrona e ora dalla richiesta, il resto dalla pianificata.
// Il piano di cura la segue solo se è ancora libero e l'utente può collegarlo.
function plannedAppointment(body, store, permissions) {
  const { plannedVisitId, plannedVersion } = body;
  if (typeof plannedVisitId !== 'string' || !recordId.test(plannedVisitId) || !Number.isSafeInteger(plannedVersion) || plannedVersion < 1) {
    throw new HttpError(400, 'Visita pianificata non valida.');
  }
  if (Object.keys(body).some(key => !['plannedVisitId', 'plannedVersion', 'operatoryId', 'startMinute'].includes(key))) {
    throw new HttpError(400, 'La prenotazione indica solo poltrona e ora: il resto viene dalla visita pianificata.');
  }
  const planned = store.plannedVisits.get(plannedVisitId);
  if (!planned) throw new HttpError(404, 'Visita pianificata non trovata.');
  const built = { patientId: planned.patientId, operatoryId: body.operatoryId, startMinute: body.startMinute };
  for (const field of plannedFields) if (planned[field] !== undefined) built[field] = planned[field];
  if (built.typeId && !store.studio.appointmentTypes.get(built.typeId)?.active) delete built.typeId;
  let planSkipped = false;
  if (planned.planId) {
    const free = permissions.includes('workflow:write') && store.workflow.bookablePlanIds(planned.patientId).includes(planned.planId);
    if (free) built.planId = planned.planId;
    else planSkipped = true;
  }
  return { body: built, planSkipped, plannedVisitId, plannedVersion };
}

function versionFrom(body) {
  if (!Number.isSafeInteger(body.version) || body.version < 1) {
    throw new HttpError(400, 'Versione dell’appuntamento mancante o non valida.');
  }
  return body.version;
}

function applyInput(operation) {
  try {
    return operation();
  } catch (error) {
    if (error instanceof TypeError) throw new HttpError(400, error.message);
    throw error;
  }
}

function csvEuro(value) {
  const cents = BigInt(value);
  const digits = (cents < 0n ? -cents : cents).toString().padStart(3, '0');
  return (cents < 0n ? '-' : '') + digits.slice(0, -2) + ',' + digits.slice(-2);
}

function reportCsv(days, language, spreadsheet, includeOutstanding = false) {
  const separator = spreadsheet ? ';' : ',';
  const headings = spreadsheet
    ? ['Data', 'Prenotati', 'Disdetti', 'Prestazioni'].map(label => translate(language, label))
      .concat(['Incassato', 'Addebitato'].map(label => translate(language, label) + ' (EUR)'))
    : ['data', 'appuntamenti_attivi', 'appuntamenti_disdetti', 'prestazioni', 'incassi_centesimi', 'addebiti_centesimi'];
  if (includeOutstanding) headings.push(spreadsheet ? translate(language, 'Residuo addebiti') + ' (EUR)' : 'residuo_addebiti_centesimi');
  const rows = [headings.join(separator)];
  for (const { date, scheduled, broken, procedures, receivedCents, billedCents, outstandingCents } of days) {
    const amounts = spreadsheet ? [csvEuro(receivedCents), csvEuro(billedCents)] : [receivedCents, billedCents];
    if (includeOutstanding) amounts.push(spreadsheet ? csvEuro(outstandingCents) : outstandingCents);
    rows.push([date, scheduled, broken, procedures, ...amounts].join(separator));
  }
  return (spreadsheet ? '\uFEFF' : '') + rows.join('\r\n') + '\r\n';
}

function writeDocument(response, document, preview) {
  const { metadata, content } = document;
  const extension = documentExtensions.get(metadata.mimeType);
  const original = encodeURIComponent(metadata.name.toWellFormed()).replace(/[!'()*]/g, character =>
    '%' + character.charCodeAt(0).toString(16).toUpperCase());
  const disposition = preview ? 'inline' : 'attachment';
  // Il PDF si apre in un riquadro della pagina: solo questa risposta può stare in una cornice, e solo della stessa origine.
  if (preview && metadata.mimeType === 'application/pdf') response.setHeader('Content-Security-Policy', "default-src 'none'; frame-ancestors 'self'");
  response.writeHead(200, {
    'Content-Type': metadata.mimeType,
    'Content-Length': content.length,
    'Content-Disposition': disposition + '; filename="allegato' + extension + '"'
      + "; filename*=UTF-8''" + original,
  });
  response.end(content);
}

function saved(result) {
  if (result.missing) throw new HttpError(404, 'Appuntamento non trovato.');
  if (result.stale) throw new HttpError(409, 'L’appuntamento è cambiato. Aggiorna l’agenda e riprova.');
  if (result.broken) throw new HttpError(409, 'L’appuntamento è già disdetto.');
  if (result.completed) throw new HttpError(409, 'L’appuntamento è già completato.');
  if (result.timeLocked) throw new HttpError(409, 'L’orario dell’appuntamento è bloccato: sbloccalo prima di spostarlo o cambiarne la durata.');
  if (result.arrivalInvalid) throw new HttpError(400, 'L’ora di arrivo richiesta deve precedere l’inizio della visita, al massimo di 12 ore.');
  if (result.conflicts) {
    if (result.conflicts.some(conflict => conflict.kind === 'blockout' && conflict.reason !== 'type')) {
      throw new HttpError(409, 'La poltrona ha un blocco in questa fascia.', { conflicts: result.conflicts });
    }
    if (result.conflicts.some(conflict => conflict.kind === 'blockout')) {
      throw new HttpError(409, 'Il blocco in questa fascia ammette solo altri tipi di appuntamento.', { conflicts: result.conflicts });
    }
    if (result.conflicts.every(conflict => conflict.kind === 'patient')) {
      throw new HttpError(409, 'Il paziente ha già un appuntamento in questa fascia.', { conflicts: result.conflicts });
    }
    throw new HttpError(409, 'La poltrona è già occupata in questa fascia.', { conflicts: result.conflicts });
  }
  return result;
}

// Messaggi HL7 ricevuti via MLLP: elaborazione, registro e audit; restituisce l'ACK da rispedire.
// Come per le richieste HTTP, con il registro degli accessi non disponibile le modifiche sono sospese: il mittente ritenta.
export function hl7InboundHandler(store, { audit, auditAvailable }) {
  const record = (targetId, status) => audit({ actor: 'hl7:mllp', operation: 'hl7:inbound', targetId, status });
  return text => {
    if (!auditAvailable()) {
      record(null, 503);
      return store.hl7.unavailable(text);
    }
    const { ack, status, patientId } = store.hl7.receive(text);
    record(patientId ?? null, status);
    return ack;
  };
}

// Invio MLLP verso il sistema configurato: restituisce il testo dell'ACK.
export function createHl7Sender({ host, port, timeoutMs = 10_000 }) {
  return message => sendMllp({ host, port, message, timeoutMs });
}

export function createAgendaServer(store, { oidc, localAuth, publicOrigin, loopbackPort, reminderSender, hl7Sender, gateways = {}, webhookSecret, rateLimits, backups } = {}) {
  if (localAuth && (oidc || publicOrigin)) throw new TypeError('L’accesso locale richiede l’indirizzo di loopback.');
  if (loopbackPort !== undefined && (!localAuth || !Number.isInteger(loopbackPort) || loopbackPort < 1 || loopbackPort > 65535)) {
    throw new TypeError('La porta pubblicata su loopback richiede account locali e una porta valida.');
  }
  const auth = oidc ?? localAuth;
  const mode = oidc ? 'oidc' : localAuth ? 'local' : 'demo';
  // Cartella con la sovrapposizione dell'odontogramma (prestazioni non annullate, piani e problemi aperti).
  function clinicalChart(id) {
    const chart = store.clinical.get(id);
    const odontogram = odontogramOverlay({ procedures: chart.procedures.filter(item => !item.voidedAt),
      plans: store.treatment.list(id), problems: store.problems.list(id) });
    if (odontogram.length) chart.odontogram = odontogram;
    return { ...chart, ...store.toothChart.get(id) };
  }
  // Paziente in Cartella: nota di trattamento e premedicazione; le altre parti solo con la lettura del modulo da cui vengono.
  function clinicalSummary(id, permissions, timeZone) {
    const day = studioToday(timeZone);
    const summary = { care: store.careNotes.get(id) };
    if (permissions.includes('patients:read')) {
      const { birthDate, billingTypeId, firstVisit, primaryProviderId, secondaryProviderId, referralSource } = store.patientRegistry.get(id);
      const names = new Map(store.availability.providers().map(item => [item.id, item.name]));
      const referredBy = store.referrals.list(id).filter(item => item.direction === 'from').map(item => item.referrer.name);
      summary.info = { birthDate, billingTypeId, firstVisit, providers: [primaryProviderId, secondaryProviderId].map(item => names.get(item)).filter(Boolean),
        referredBy: referredBy.length ? referredBy : [referralSource].filter(Boolean) };
      summary.fields = store.patientFields.forPatient(id, { location: 'clinical' });
    }
    if (permissions.includes('insurance:read')) {
      summary.insurance = store.insurance.list(id).filter(item => item.validFrom <= day && (item.validTo === null || item.validTo >= day))
        .sort((a, b) => (a.ordinal ?? 9) - (b.ordinal ?? 9)).map(item => ({ insurer: item.insurer, ...(item.sharedPlanName && { planName: item.sharedPlanName }) }));
    }
    if (permissions.includes('agenda:read')) {
      const types = new Map(store.studio.appointmentTypes.list({ includeInactive: true }).map(item => [item.id, item.name]));
      summary.planned = store.plannedVisits.list({ patientId: id }).map(visit => ({ ...visit, ...(types.has(visit.typeId) && { typeName: types.get(visit.typeId) }) }));
    }
    if (permissions.includes('treatment:read')) {
      summary.plans = store.treatment.list(id).map(plan => ({ id: plan.id, title: plan.title, status: plan.status, createdAt: plan.createdAt,
        totalCents: plan.totalCents, lines: plan.lines.length, completed: plan.lines.filter(line => line.completed).length }));
    }
    if (permissions.includes('documents:read')) {
      // Le firme dei consensi sono immagini, ma non sono cliniche.
      summary.images = store.documents.list(id, { editable: true })
        .filter(item => ['image/png', 'image/jpeg'].includes(item.mimeType) && item.folder !== 'consensi')
        .map(item => ({ id: item.id, name: item.name, folder: item.folder, description: item.description, ...(item.view && { view: item.view }), date: item.acquiredOn ?? item.createdAt.slice(0, 10) }))
        .sort((a, b) => b.date.localeCompare(a.date)).slice(0, 60);
    }
    return summary;
  }
  // Odontogramma com'era registrato alla fine di un giorno.
  function odontogramAt(id, date) {
    const { dayOf } = store.toothChart;
    const { procedures } = store.clinical.get(id);
    return { date, teeth: store.toothChart.statusesAt(id, date), ...store.toothChart.get(id, date),
      odontogram: odontogramOverlay({ procedures: proceduresAt(procedures, date, dayOf),
        plans: plansAt(store.treatment.list(id), procedures, date, dayOf), problems: problemsAt(store.problems.list(id), date) }) };
  }
  const oidcOrigin = oidc && new URL(publicOrigin);
  if (oidcOrigin && (oidcOrigin.protocol !== 'https:' || publicOrigin !== oidcOrigin.origin)) {
    throw new TypeError('L’origine pubblica deve essere un’origine HTTPS senza percorso.');
  }
  // Dopo una scrittura dell'audit non riuscita le modifiche sono sospese finché il registro torna disponibile.
  let auditAvailable = true;
  function audit(entry) {
    try {
      store.audit.add(entry);
      auditAvailable = true;
    } catch (error) {
      auditAvailable = false;
      console.error('Scrittura audit non riuscita:', error.code ?? error.name);
    }
  }
  // Consegna della coda HL7 in uscita: una sola esecuzione alla volta, dal timer o da «Invia ora».
  let hl7Dispatch;
  function deliverHl7({ force = false } = {}) {
    if (!hl7Sender) return Promise.resolve(null);
    // «Invia ora» durante una consegna in corso: attende e riparte, senza ereditare le attese tra i tentativi.
    if (force && hl7Dispatch) return hl7Dispatch.catch(() => {}).then(() => deliverHl7({ force }));
    hl7Dispatch ??= store.hl7.deliver(hl7Sender, Date.now(), { force }).finally(() => { hl7Dispatch = undefined; });
    return hl7Dispatch;
  }
  const communications = createCommunicationRoutes({ store, gateways, reminderSender, webhookSecret, publicOrigin: oidcOrigin?.origin,
    json, parseBody, readBody, audit, rateLimits });
  const accessRoutes = createAccessRoutes({ store, auth, mode, json, parseBody });
  const taskRoutes = createTaskRoutes({ store, mode, json, parseBody, backups });
  const billingRoutes = createBillingRoutes({ store, json, parseBody, communications, translate });
  const depositRoutes = createDepositRoutes({ store, json, parseBody, communications, gateways });
  const inventoryRoutes = createInventoryRoutes({ store, json, parseBody, changesOf: fieldChanges });
  const mailRoutes = createMailRoutes({ store, gateways, json, parseBody, changesOf: fieldChanges });
  const backupRoutes = createBackupRoutes({ backups, json, parseBody, audit });
  const insuranceRoutes = createInsuranceRoutes({ store, json, parseBody });
  const timeclockRoutes = createTimeclockRoutes({ store, mode, json, parseBody });
  // Dati dell'archivio che servono a decidere un permesso (regole in auth/permissions.mjs).
  const facts = {
    accountEntry: (patientId, id) => typeof id === 'string' ? store.account.get(patientId).entries.find(entry => entry.id === id) : undefined,
    householdPaymentDate: (patientId, id) => store.account.householdPayments.dateOf(patientId, id),
  };
  const captures = createCaptureRoutes({ store, json, parseBody, writeDocument, audit, auditAvailable: () => auditAvailable });
  const reminderChannels = reminderSender ? reminderSender.channels ?? ['sms'] : [];
  const attemptedUser = body => typeof body?.username === 'string'
    ? body.username.replace(/\p{Cc}/gu, '').slice(0, 64) || null : null;

  const server = createServer((request, response) => actorContext.run({ user: null }, () => handle(request, response)));
  async function handle(request, response) {
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Referrer-Policy', 'no-referrer');
    response.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; frame-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'");
    const { method, headers } = request;
    let language = requestLocale(headers.cookie, headers['accept-language']);
    response.setHeader('Vary', 'Accept-Language, Cookie');
    try {
      const actualPort = server.address().port;
      const requestOrigin = oidcOrigin ?? new URL('http://' + bindAddress + ':' + (loopbackPort ?? actualPort));
      const { host, origin } = requestOrigin;
      if (headers.host !== host) throw new HttpError(403, 'Usa l’indirizzo configurato per il server.');
      if (!request.url.startsWith('/') || request.url.startsWith('//')) {
        throw new HttpError(400, 'Percorso non valido.');
      }
      const url = new URL(request.url, origin);
      if (url.origin !== origin) throw new HttpError(400, 'Percorso non valido.');
      if (method === 'GET' && url.pathname === '/healthz') {
        response.writeHead(204).end();
        return;
      }
      if (method === 'POST' && url.pathname === '/confirm-appointment') {
        if (headers.origin !== origin) throw new HttpError(403, 'Origine della richiesta non autorizzata.');
        const { token } = await parseBody(request, 512);
        if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(token)
          || !store.reminders.confirm(token, Math.floor(Date.now() / 60_000))) {
          throw new HttpError(404, 'Link di conferma non valido o scaduto.');
        }
        json(response, 200, { confirmed: true });
        return;
      }
      if (await communications.handlePublic({ request, response, url, origin, language, auditAvailable })) return;
      if (method === 'GET' && ['/', '/login', '/profile', '/confirm-appointment', '/book', '/offer', '/checkin'].includes(url.pathname)) {
        const selected = normalizeLocale(url.searchParams.get('lang'));
        if (selected) {
          language = selected;
          if (!['/confirm-appointment', '/book', '/offer', '/checkin'].includes(url.pathname)) response.appendHeader('Set-Cookie',
            `odw-locale=${language}; Path=/; Max-Age=31536000; HttpOnly; SameSite=Lax${oidcOrigin ? '; Secure' : ''}`);
        }
      }
      // Sistemi esterni: token Bearer sulle sole API, senza cookie di sessione né controllo dell'origine del browser.
      const fhirRequest = url.pathname === fhirBase || url.pathname.startsWith(fhirBase + '/') || url.pathname.startsWith('/fhir/');
      const bearer = url.pathname.startsWith('/api/') || fhirRequest ? /^Bearer (\S+)$/.exec(headers.authorization ?? '')?.[1] : undefined;
      let user = bearer !== undefined ? store.apiTokens.authenticate(bearer) : auth?.session(request, { passive: url.pathname === '/api/staff-alerts' }) ?? null;
      const authenticated = Boolean(auth) || bearer !== undefined;
      // Autore delle scritture per lo storico degli appuntamenti (trigger nella stessa transazione).
      // Gruppi e permessi attuali: una modifica in Tabelle vale dalla richiesta successiva, anche per le sessioni aperte.
      const access = user && store.access.resolve(user, mode);
      if (access && !access.active) user = null;
      actorContext.getStore().user = user;
      // Password provvisoria o verifica in due passaggi da attivare: fino ad allora si apre solo il profilo.
      const permissions = !authenticated
        ? [...permissionsFor(['reception', 'clinico', 'contabilita', 'esportazione']), 'patients:merge', 'timeclock:manage']
        : user && !user.setup ? access.permissions : [];
      const limits = user && !user.setup ? access.limits : {};
      const chairs = store.studio.operatories.list();
      const operatoryIds = chairs.map(chair => chair.id);
      const agendaOperatories = () => chairs.map(({ id, name, providerId, hygienistId }, index) => ({
        id, name: name || translate(language, 'Poltrona {0}', index + 1), ...(providerId && { providerId }), ...(hygienistId && { hygienistId }) }));
      const { timeZone } = store.studio.settings.get();
      // FHIR R4: solo token API; il CapabilityStatement (/metadata) è pubblico. Errori come OperationOutcome.
      if (fhirRequest) {
        await handleFhir({ request, response, url, user, bearer, permissions: bearer !== undefined ? permissions : [],
          store, reads: store.fhir, audit, auditAvailable: () => auditAvailable, origin, timeZone,
          translate: message => translateError(language, message) });
        return;
      }
      // Esegue la scrittura e registra nell'audit i valori prima e dopo: letture e scrittura sono sincrone,
      // quindi nessun'altra richiesta si inserisce tra l'una e l'altra.
      const recorded = (read, operation) => {
        const before = read();
        const result = applyInput(operation);
        response.auditChanges = listChanges(before, read());
        // Voce nuova senza identificativo nel percorso: il riferimento dell'evento è quello della voce creata.
        const [was, now] = response.auditChanges?.record ?? [];
        if (response.auditTarget === undefined && was === null && typeof now === 'string' && /^[A-Za-z0-9:_-]{1,80}$/.test(now)) response.auditTarget = now;
        return result;
      };
      const chartRows = id => {
        const { notes, teeth, procedures } = store.clinical.get(id);
        return [...notes, ...teeth, ...procedures];
      };
      const accountRows = id => store.account.get(id).entries;
      const catalogRows = () => store.account.listProcedures({ includeInactive: true, includeCategory: true });

      if (oidc && url.pathname === '/auth/login' && method === 'GET') {
        return await oidc.begin(request, response);
      }
      const oidcCallback = oidc && url.pathname === '/auth/callback' && method === 'GET';
      const localLogin = localAuth && url.pathname === '/auth/login' && method === 'POST';
      if (oidcCallback || localLogin) {
        let credentials;
        try {
          if (localLogin) {
            if (headers.origin !== origin) throw new HttpError(403, 'Origine della richiesta non autorizzata.');
            credentials = await parseBody(request, 4096);
            user = await localAuth.login(request, response, credentials);
          } else {
            user = await oidc.callback(request, response, url);
          }
          audit({ actor: user?.sub, operation: 'auth:login', status: response.statusCode });
        } catch (error) {
          // Il tentativo fallito resta attribuito al nome utente indicato, senza la password.
          audit({ actor: attemptedUser(credentials), operation: 'auth:login', status: error.status ?? 500 });
          throw error;
        }
        return;
      }
      if (auth && url.pathname === '/auth/logout' && method === 'POST') {
        if (headers.origin !== origin) throw new HttpError(403, 'Origine della richiesta non autorizzata.');
        await auth.logout(request, response);
        audit({ actor: user?.sub, operation: 'auth:logout', status: response.statusCode });
        return;
      }

      if (auth && method === 'GET' && url.pathname === '/' && !user) {
        response.writeHead(303, { Location: '/login' });
        response.end();
        return;
      }
      if (url.pathname === '/profile' && !(localAuth?.profile && user)) {
        response.writeHead(303, { Location: auth && !user ? '/login' : '/' });
        response.end();
        return;
      }
      if (user?.setup && method === 'GET' && url.pathname === '/') {
        response.writeHead(303, { Location: '/profile' });
        response.end();
        return;
      }
      if (method === 'GET' && staticFiles.has(url.pathname)) {
        const [defaultFile, type] = staticFiles.get(url.pathname);
        const file = localAuth && url.pathname === '/login' ? 'login-local.html' : defaultFile;
        const asset = new URL('./public/' + file, import.meta.url);
        const isPage = type.startsWith('text/html');
        const contents = isPage
          ? renderLocalizedPage(await readFile(asset, 'utf8'), language, url.pathname)
          : await readFile(asset);
        if (isPage) response.setHeader('Content-Language', language);
        response.writeHead(200, { 'Content-Type': type });
        response.end(contents);
        return;
      }

      if (url.pathname === '/api/session' && method === 'GET') {
        if (auth && !user) throw new HttpError(401, 'Accedi per continuare.');
        const timing = auth?.timing?.(request);
        json(response, 200, {
          mode,
          user: { id: user?.sub ?? 'demo', name: user?.name ?? translate(language, 'Demo locale'), roles: user?.roles ?? [],
            ...(access?.providerId && { providerId: access.providerId }) },
          permissions, limits,
          ...(localAuth?.profile && user && { profile: true }),
          ...(user?.setup && { setup: user.setup }),
          studio: { timeZone, openingHours: store.studio.settings.get().openingHours },
          ...(timing && { session: {
            idleTimeoutSeconds: timing.idleTimeout / 1000,
            expiresAt: new Date(timing.expiresAt).toISOString(),
            idleExpiresAt: new Date(timing.idleExpiresAt).toISOString(),
          } }),
        });
        return;
      }

      if (url.pathname.startsWith('/api/')) {
        // Ogni chiamata API è registrata, anche nella demo senza autenticazione (attore "demo").
        const rule = apiRule(url.pathname, method);
        response.once('finish', () => response.auditSilent && response.statusCode < 400 || audit({
          actor: authenticated ? user?.sub ?? null : 'demo',
          operation: rule?.permission ?? 'api:unknown',
          // Le creazioni senza identificativo nel percorso indicano il riferimento con response.auditTarget.
          targetId: response.auditTarget ?? rule?.targetId ?? null,
          status: response.statusCode,
          ...(response.statusCode < 400 && response.auditChanges && { changes: response.auditChanges }),
          // Rifiuto per il permesso di una funzione: il registro indica quale mancava.
          ...(response.auditDenied && { changes: { permesso: [null, response.auditDenied] } }),
        }));
        if (bearer !== undefined && !user) throw new HttpError(401, 'Token API non valido, scaduto o revocato.');
        if (auth && !user) throw new HttpError(401, 'Accedi per continuare.');
        if (user?.setup && !rule?.self) {
          throw new HttpError(403, 'Completa il primo accesso dal Profilo.', { setupRequired: user.setup });
        }
        if (rule?.self ? !localAuth?.profile || user.api : authenticated && (!rule || !permissions.includes(rule.permission))) {
          throw new HttpError(403, 'Operazione non consentita per il tuo ruolo.');
        }
        // Punto unico dei permessi per funzione: quelli fissi della rotta subito, quelli che dipendono dal corpo in parseBody.
        if (authenticated && rule) {
          const authorize = requirements => {
            const missing = missingPermission(requirements, { permissions, limits, today: studioToday(timeZone) });
            if (!missing) return;
            response.auditDenied = missing.permission;
            throw new HttpError(403, missing.days === undefined ? 'Operazione non consentita per il tuo ruolo.'
              : `Il tuo gruppo può registrare e correggere movimenti fino a ${missing.days} giorni fa.`);
          };
          authorize(rule.functions);
          if (rule.requirements) request.authorizeBody = body => authorize(rule.requirements(body, facts));
        }
        if (method !== 'GET' && !auditAvailable) {
          throw new HttpError(503, 'Il registro degli accessi non è disponibile: le modifiche sono sospese.');
        }
      }

      if (method !== 'GET' && !user?.api && (auth || headers.origin) && headers.origin !== origin) {
        throw new HttpError(403, 'Origine della richiesta non autorizzata.');
      }
      if (await accessRoutes.handle({ request, response, url, user })) return;
      if (await communications.handleStaff({ request, response, url, origin, language, user, permissions, hasAccounts: Boolean(auth), changesOf: fieldChanges })) return;
      if (await captures.handleStaff({ request, response, url, user, permissions, changesOf: fieldChanges })) return;
      if (/^\/api\/audit(?:\.csv|\/summary|\/verify)?$/.test(url.pathname) && method === 'GET' && auth) {
        const params = url.searchParams;
        if (url.pathname === '/api/audit/verify') {
          json(response, 200, store.audit.verify());
          return;
        }
        if (url.pathname === '/api/audit' && !params.has('page')
          && !['before', 'actor', 'operation', 'targetId', 'from', 'to', 'outcome', 'category'].some(key => params.has(key))) {
          json(response, 200, { events: store.audit.latest() });
          return;
        }
        const before = params.has('before') ? Number(params.get('before')) : null;
        const actor = params.get('actor')?.trim() || null;
        const operation = params.get('operation')?.trim() || null;
        const targetId = params.get('targetId')?.trim().toLowerCase() || null;
        const outcome = params.get('outcome') || null;
        const category = params.get('category') || null;
        const start = params.get('from') ? requestDate(params.get('from')).date : null;
        const end = params.get('to') ? requestDate(params.get('to')) : null;
        if ((before !== null && (!Number.isSafeInteger(before) || before < 1))
          || [actor, operation].some(value => value && (value.length > 200 || /\p{Cc}/u.test(value)))
          || (targetId !== null && !new RegExp('^' + uuid + '$').test(targetId))
          || (outcome !== null && !['ok', 'denied', 'error'].includes(outcome))
          || (category !== null && !isAuditCategory(category))
          || (start && end && start > end.date)) throw new HttpError(400, 'Filtri del registro non validi.');
        // Giorni del filtro nel fuso dello studio, confrontati con gli istanti UTC registrati.
        const from = start ? new Date(dayRange(start, timeZone).start * 60_000).toISOString() : null;
        const to = end ? new Date(dayRange(end.date, timeZone).end * 60_000).toISOString() : null;
        if (url.pathname === '/api/audit/summary') {
          json(response, 200, store.audit.summary({ targetId, from, to }));
          return;
        }
        if (url.pathname === '/api/audit.csv') {
          const { events, truncated } = store.audit.export({ actor, operation, targetId, from, to, outcome, category });
          const cell = value => {
            const raw = String(value ?? '');
            const text = /^[=+\-@\t\r]/.test(raw) ? "'" + raw : raw;
            return /[",\r\n]/.test(text) ? '"' + text.replaceAll('"', '""') + '"' : text;
          };
          const lines = ['sequence,occurredAt,actor,operation,targetId,status,changes,category,categoryLabel',
            ...events.map(event => [event.sequence, event.occurredAt, event.actor, event.operation, event.targetId, event.status,
              event.changes ? JSON.stringify(event.changes) : '', event.category,
              translate(language, auditCategoryLabel(event.category))].map(cell).join(','))];
          response.writeHead(200, {
            'Content-Type': 'text/csv; charset=utf-8',
            'Content-Disposition': 'attachment; filename="audit-accessi.csv"',
            'X-Audit-Truncated': String(truncated),
          });
          response.end(lines.join('\r\n') + '\r\n');
          return;
        }
        json(response, 200, store.audit.page({ before, actor, operation, targetId, from, to, outcome, category }));
        return;
      }
      // Token dei sistemi esterni: creazione (valore mostrato una volta), elenco e revoca, solo per gli amministratori.
      if (url.pathname === '/api/tables/api-tokens') {
        if (!auth || user?.api) throw new HttpError(403, 'Operazione non consentita per il tuo ruolo.');
        const tokenGroups = store.access.tokenGroups();
        let created;
        if (method === 'POST') {
          const body = await parseBody(request);
          created = applyInput(() => {
            // Un token non può avere permessi che chi lo crea non ha, salvo per chi gestisce gli accessi.
            const chosen = store.access.grantsOf(Array.isArray(body.roles) ? body.roles : [], { api: true });
            if (!permissions.includes('users:manage') && chosen.permissions.some(id => !permissions.includes(id))) {
              throw new HttpError(403, 'Non puoi creare un token con permessi che non hai.');
            }
            return store.apiTokens.create(body, user, tokenGroups.map(group => group.id));
          });
          response.auditTarget = created.id;
        } else if (method === 'PATCH') {
          const body = await parseBody(request);
          applyInput(() => store.apiTokens.revoke(body?.id));
          response.auditTarget = body.id;
        } else if (method !== 'GET') {
          throw new HttpError(405, 'Metodo non supportato.');
        }
        json(response, created ? 201 : 200, { tokens: store.apiTokens.list(), roles: tokenGroups.map(group => group.id),
          groups: tokenGroups.map(({ id, name, builtin }) => ({ id, name, builtin })), ...(created && { created }) });
        return;
      }
      // Collegamenti a programmi terzi: configurazione in Tabelle (solo con accesso autenticato), avvio dalla scheda.
      const programLinkTableMatch = programLinkTablePath.exec(url.pathname);
      if (programLinkTableMatch) {
        if (!auth) throw new HttpError(403, 'Operazione non consentita per il tuo ruolo.');
        const [, linkId] = programLinkTableMatch;
        let status = 200;
        if (method === 'POST' && !linkId) {
          const body = await parseBody(request, 16 * 1024);
          const saved = applyInput(() => store.programLinks.save({ ...body, id: undefined }, user));
          response.auditTarget = saved.id;
          response.auditChanges = { collegamento: [null, saved.name] };
          status = 201;
        } else if (method === 'PUT' && linkId) {
          const body = await parseBody(request, 16 * 1024);
          const before = store.programLinks.get(linkId);
          const saved = applyInput(() => store.programLinks.save({ ...body, id: linkId }, user));
          response.auditChanges = fieldChanges(before ?? {}, saved);
        } else if (method === 'DELETE' && linkId) {
          const body = await parseBody(request);
          const removed = applyInput(() => store.programLinks.remove(linkId, body?.version));
          response.auditChanges = { collegamento: [removed.name, null] };
        } else if (method !== 'GET' || linkId) {
          throw new HttpError(405, 'Metodo non supportato.');
        }
        json(response, status, {
          links: store.programLinks.list(), kinds: programLinkKinds, locations: programLinkLocations,
          placeholders: programLinkPlaceholders, allowedSchemes: store.programLinks.allowedSchemes(),
        });
        return;
      }
      if (url.pathname === '/api/program-links') {
        if (method !== 'GET') throw new HttpError(405, 'Metodo non supportato.');
        json(response, 200, { links: store.programLinks.listEnabled() });
        return;
      }
      const programLaunchMatch = programLinkLaunchPath.exec(url.pathname);
      if (programLaunchMatch) {
        if (method !== 'GET') throw new HttpError(405, 'Metodo non supportato.');
        const [, patientId, linkId] = programLaunchMatch;
        const patient = store.patientRegistry.get(patientId);
        if (!patient) throw new HttpError(404, 'Paziente non trovato.');
        const location = url.searchParams.get('location') ?? undefined;
        if (!programLinkLocations.includes(location)) throw new HttpError(400, 'Posizione del pulsante non valida.');
        const { link, result } = store.programLinks.launch(linkId, patient, location);
        response.auditChanges = { collegamento: [null, link.name] };
        if (result.kind === 'file') {
          response.writeHead(200, {
            'Content-Type': result.contentType,
            'Content-Disposition': 'attachment; filename="' + result.fileName + '"',
          });
          response.end(result.content);
          return;
        }
        json(response, 200, { kind: result.kind, url: result.url, name: link.name });
        return;
      }
      if (url.pathname === '/api/tables/message-templates') {
        if (!auth) throw new HttpError(403, 'Operazione non consentita per il tuo ruolo.');
        if (method === 'PUT') {
          const body = await parseBody(request, 8192);
          const before = body?.id ? store.messageTemplates.get(body.id) : null;
          const saved = applyInput(() => store.messageTemplates.save(body));
          response.auditTarget = saved.id;
          response.auditChanges = fieldChanges(before ?? {}, saved);
        } else if (method !== 'GET') {
          throw new HttpError(405, 'Metodo non supportato.');
        }
        json(response, 200, { templates: store.messageTemplates.list({ includeInactive: true }), placeholders: templatePlaceholders });
        return;
      }
      const studioFormsMatch = studioFormsPath.exec(url.pathname);
      if (studioFormsMatch) {
        if (!auth) throw new HttpError(403, 'Operazione non consentita per il tuo ruolo.');
        const [, id] = studioFormsMatch;
        const forms = store.documentForms;
        if (method === 'POST' && !id) {
          const body = await parseBody(request, maxUploadBytes);
          response.auditTarget = recorded(() => forms.list(), () => forms.create(body));
        } else if (method === 'PATCH' && id) {
          const body = await parseBody(request);
          recorded(() => forms.list(), () => forms.update(id, body));
        } else if (method === 'DELETE' && id) {
          recorded(() => forms.list(), () => forms.remove(id, Number(url.searchParams.get('version') ?? NaN)));
        } else if (method !== 'GET' || id) throw new HttpError(405, 'Metodo non supportato.');
        json(response, method === 'POST' ? 201 : 200, { forms: forms.list() });
        return;
      }
      const configurableTemplatesMatch = configurableTemplatesPath.exec(url.pathname);
      if (configurableTemplatesMatch) {
        if (!auth) throw new HttpError(403, 'Operazione non consentita per il tuo ruolo.');
        const [, kind, id] = configurableTemplatesMatch;
        const templates = kind === 'document' ? store.documents.settings : store.prescriptions.templates;
        if (method === 'POST' && !id) {
          const body = await parseBody(request, 32_768);
          response.auditTarget = recorded(() => templates.list(), () => templates.create(body));
        } else if (method === 'PATCH' && id) {
          const body = await parseBody(request, 32_768);
          const outcome = recorded(() => templates.list(), () => templates.update(id, body));
          if (outcome === 'missing') throw new HttpError(404, 'Modello non trovato.');
          if (outcome === 'stale') throw new HttpError(409, 'Il modello è cambiato. Aggiorna e riprova.');
        } else if (method !== 'GET' || id) {
          throw new HttpError(405, 'Metodo non supportato.');
        }
        json(response, method === 'POST' ? 201 : 200, { templates: templates.list() });
        return;
      }

      // Farmaci: elenco, importazione ed esportazione CSV, in Tabelle → Farmaci.
      const drugTableMatch = /^\/api\/tables\/prescription-drugs(?:([.]csv)|\/import\/(preview|apply)|\/([A-Za-z0-9-]{1,64}))?$/.exec(url.pathname);
      if (drugTableMatch) {
        if (!auth) throw new HttpError(403, 'Operazione non consentita per il tuo ruolo.');
        const [, csv, step, id] = drugTableMatch;
        const drugs = store.prescriptions.drugTable;
        if (csv) {
          if (method !== 'GET') throw new HttpError(405, 'Metodo non supportato.');
          response.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="farmaci.csv"' });
          response.end(drugsCsv(drugs.list(), label => translate(language, label)));
          return;
        }
        if (step) {
          if (method !== 'POST') throw new HttpError(405, 'Metodo non supportato.');
          const body = await parseBody(request, 262_144);
          const headerNames = label => [label, ...['pt-PT', 'pt-AO'].map(tag => translate(tag, label))];
          const outcome = recorded(() => drugs.list(), () => drugs.importCsv(body, { apply: step === 'apply', headerNames }));
          if (outcome === 'stale') throw new HttpError(409, 'L’elenco dei farmaci è cambiato. Ripeti l’anteprima.');
          for (const item of outcome.items) if (item.error) item.error = translateError(language, item.error);
          json(response, 200, outcome);
          return;
        }
        if (method === 'POST' && !id) {
          const body = await parseBody(request, 16_384);
          response.auditTarget = recorded(() => drugs.list(), () => drugs.create(body));
        } else if (method === 'PATCH' && id) {
          const body = await parseBody(request, 16_384);
          const outcome = recorded(() => drugs.list(), () => drugs.update(id, body));
          if (outcome === 'missing') throw new HttpError(404, 'Farmaco non trovato.');
          if (outcome === 'stale') throw new HttpError(409, 'Il farmaco è cambiato. Aggiorna e riprova.');
        } else if (method !== 'GET' || id) {
          throw new HttpError(405, 'Metodo non supportato.');
        }
        json(response, method === 'POST' ? 201 : 200, { drugs: drugs.list() });
        return;
      }

      if (url.pathname === '/api/agenda/configuration') {
        if (method !== 'GET') throw new HttpError(405, 'Metodo non supportato.');
        json(response, 200, {
          studioViews: store.studio.agendaViews.list(),
          personalViews: store.savedViews.list(user?.sub ?? 'demo'),
          preferences: store.studio.agendaPreferences.get(),
        });
        return;
      }
      if (url.pathname === '/api/documents/preferences') {
        const actor = user?.sub ?? 'demo';
        if (method === 'PUT') {
          const body = await parseBody(request);
          applyInput(() => store.documentPreferences.save(actor, body));
        } else if (method !== 'GET') throw new HttpError(405, 'Metodo non supportato.');
        json(response, 200, { preferences: store.documentPreferences.get(actor) });
        return;
      }
      const studioTable = /^\/api\/tables\/(agenda-views|agenda-preferences|operatories|providers|appointment-types|appointment-fields|appointment-rules|image-settings|mount-layouts|imaging-devices|studio|studio-profile)$/.exec(url.pathname);
      if (studioTable) {
        if (!auth) throw new HttpError(403, 'Operazione non consentita per il tuo ruolo.');
        const [, table] = studioTable;
        if (method === 'PUT') {
          const body = await parseBody(request, table === 'mount-layouts' ? 65_536 : undefined);
          const tableReader = { studio: () => store.studio.settings.get(), 'studio-profile': () => store.studio.profile.get(),
            'agenda-preferences': store.studio.agendaPreferences.get, 'image-settings': store.documents.imageDefaults.get }[table];
          const before = tableReader?.();
          if (table === 'operatories') {
            recorded(() => store.studio.operatories.list({ includeInactive: true }), () => store.studio.operatories.save(body));
          }
          else if (table === 'providers') {
            const before = store.availability.providers().find(item => item.id === body?.id);
            response.auditChanges = fieldChanges(before, store.availability.saveProvider(body));
          }
          else if (table === 'appointment-types') {
            recorded(() => store.studio.appointmentTypes.list({ includeInactive: true }), () => store.studio.appointmentTypes.save(body));
          }
          else if (table === 'appointment-fields') {
            recorded(() => store.studio.appointmentFields.list({ includeInactive: true }), () => store.studio.appointmentFields.save(body));
          }
          else if (table === 'appointment-rules') {
            recorded(store.appointmentRules.list, () => store.appointmentRules.save(body));
          }
          else if (table === 'agenda-views') {
            recorded(() => store.studio.agendaViews.list({ includeInactive: true }), () => store.studio.agendaViews.save(body));
          }
          else if (table === 'agenda-preferences') applyInput(() => store.studio.agendaPreferences.save(body));
          else if (table === 'mount-layouts') recorded(store.mounts.layouts.list, () => store.mounts.layouts.save(body));
          else if (table === 'imaging-devices') recorded(store.imagingDevices.list, () => store.imagingDevices.save(body));
          else if (table === 'image-settings') applyInput(() => store.documents.imageDefaults.save(body));
          else if (table === 'studio-profile') applyInput(() => store.studio.profile.save(body));
          else applyInput(() => store.studio.settings.save(body, { today: studioToday(timeZone) }));
          if (tableReader) response.auditChanges = fieldChanges(before, tableReader());
        } else if (method !== 'GET') {
          throw new HttpError(405, 'Metodo non supportato.');
        }
        const conflictCount = method === 'PUT' && ['operatories', 'studio'].includes(table) ? { conflicts: upcomingConflicts(store) } : {};
        if (table === 'operatories') json(response, 200, { operatories: store.studio.operatories.list({ includeInactive: true }), ...conflictCount });
        else if (table === 'providers') json(response, 200, { providers: store.availability.providers() });
        else if (table === 'appointment-types') json(response, 200, { appointmentTypes: store.studio.appointmentTypes.list({ includeInactive: true }) });
        else if (table === 'appointment-fields') json(response, 200, { appointmentFields: store.studio.appointmentFields.list({ includeInactive: true }) });
        else if (table === 'appointment-rules') json(response, 200, { appointmentRules: store.appointmentRules.list() });
        else if (table === 'agenda-views') json(response, 200, { studioViews: store.studio.agendaViews.list({ includeInactive: true }) });
        else if (table === 'agenda-preferences') json(response, 200, { preferences: store.studio.agendaPreferences.get() });
        else if (table === 'mount-layouts') json(response, 200, { layouts: store.mounts.layouts.list() });
        else if (table === 'imaging-devices') json(response, 200, { devices: store.imagingDevices.list(), services: captures.connected() });
        else if (table === 'image-settings') json(response, 200, { settings: store.documents.imageDefaults.get() });
        else if (table === 'studio-profile') json(response, 200, { profile: store.studio.profile.get() });
        else json(response, 200, { settings: store.studio.settings.get(), ...conflictCount });
        return;
      }

      // Definizioni configurabili: gestione in Tabelle (con prima e dopo nell'audit), lettura per tutte le schermate.
      const definitionTable = /^\/api\/tables\/definitions(?:\/([a-z-]+))?$/.exec(url.pathname);
      if (definitionTable) {
        if (!auth) throw new HttpError(403, 'Operazione non consentita per il tuo ruolo.');
        const [, category] = definitionTable;
        if (!category) {
          if (method !== 'GET') throw new HttpError(405, 'Metodo non supportato.');
          json(response, 200, { categories: store.studio.definitions.meta(), definitions: store.studio.definitions.all() });
          return;
        }
        if (!store.studio.definitions.categories().includes(category)) throw new HttpError(404, 'Categoria di definizioni non trovata.');
        const rows = () => store.studio.definitions.list(category, { includeInactive: true }).map(row => ({ ...row, category }));
        if (method === 'PUT') {
          const body = await parseBody(request);
          recorded(rows, () => store.studio.definitions.save(category, body));
        } else if (method === 'DELETE') {
          const body = await parseBody(request);
          recorded(rows, () => store.studio.definitions.remove(category, body?.id, body?.version));
        } else if (method !== 'GET') throw new HttpError(405, 'Metodo non supportato.');
        json(response, 200, { definitions: store.studio.definitions.list(category, { includeInactive: true }),
          ...(category === 'block-type' && method !== 'GET' && { conflicts: upcomingConflicts(store) }) });
        return;
      }
      // Listini: elenco e dati, prezzi per prestazione, variazione percentuale, importazione ed esportazione CSV.
      const feeScheduleMatch = /^\/api\/tables\/fee-schedules(?:\/(studio|[0-9a-f-]{36})(?:([.]csv)|\/(prices|adjust|import)(?:\/(preview|apply))?)?)?$/.exec(url.pathname);
      if (feeScheduleMatch) {
        if (!auth) throw new HttpError(403, 'Operazione non consentita per il tuo ruolo.');
        const [, id, csv, tool, step] = feeScheduleMatch;
        const schedules = store.account.feeSchedules;
        if (!id) {
          if (method === 'PUT') {
            const body = await parseBody(request);
            recorded(schedules.list, () => schedules.save(body));
          } else if (method !== 'GET') throw new HttpError(405, 'Metodo non supportato.');
          json(response, 200, { feeSchedules: schedules.list() });
          return;
        }
        if (recordId.test(id)) response.auditTarget = id;
        if (!tool) {
          if (method !== 'GET') throw new HttpError(405, 'Metodo non supportato.');
          const { schedule, items } = schedules.detail(id);
          if (!csv) {
            json(response, 200, { schedule, items });
            return;
          }
          const cell = raw => {
            const text = /^[=+\-@\t\r]/.test(raw) ? "'" + raw : raw;
            return /[";\r\n]/.test(text) ? '"' + text.replaceAll('"', '""') + '"' : text;
          };
          const lines = ['\uFEFF' + ['Codice', 'Descrizione', 'Prezzo (EUR)'].map(label => translate(language, label)).join(';'),
            ...items.map(item => [cell(item.code), cell(translate(language, item.label)),
              item.priceCents === null ? '' : csvEuro(item.priceCents)].join(';'))];
          response.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="listino.csv"' });
          response.end(lines.join('\r\n') + '\r\n');
          return;
        }
        if ((tool === 'prices') === Boolean(step)) throw new HttpError(404, 'Risorsa non trovata.');
        if (method !== (tool === 'prices' ? 'PUT' : 'POST')) throw new HttpError(405, 'Metodo non supportato.');
        const body = await parseBody(request, 131_072);
        const apply = step === 'apply';
        const operation = () => tool === 'prices' ? schedules.setPrices(id, body)
          : tool === 'adjust' ? schedules.adjust(id, body, { apply }) : schedules.importCsv(id, body, { apply });
        json(response, 200, tool === 'prices' || apply ? recorded(() => schedules.prices(id), operation) : applyInput(operation));
        return;
      }
      // Lettura per ogni ruolo: voci delle Definizioni e listini, per menu e etichette delle schermate.
      if (url.pathname === '/api/definitions') {
        if (method !== 'GET') throw new HttpError(405, 'Metodo non supportato.');
        json(response, 200, {
          definitions: store.studio.definitions.all(),
          feeSchedules: store.account.feeSchedules.list().map(({ id, name, active, isDefault }) => ({ id, name, active, isDefault })),
        });
        return;
      }
      if (url.pathname === '/api/account/definitions') {
        if (method !== 'GET') throw new HttpError(405, 'Metodo non supportato.');
        json(response, 200, {
          paymentMethods: store.studio.definitions.list('payment-method', { includeInactive: true }),
          adjustmentTypes: store.studio.definitions.list('adjustment-type', { includeInactive: true }),
          // Operatori per il movimento: nome e stato, senza gli altri dati della tabella.
          providers: store.availability.providers().map(({ id, name, active }) => ({ id, name, active: Boolean(active) })),
        });
        return;
      }

      const carrierTable = /^\/api\/tables\/carriers(?:\/([A-Z0-9][A-Z0-9._-]{0,31}))?$/.exec(url.pathname);
      if (carrierTable) {
        if (!auth) throw new HttpError(403, 'Operazione non consentita per il tuo ruolo.');
        const code = carrierTable[1] ?? null;
        if (method === 'PUT' && code === null) {
          const body = await parseBody(request);
          const outcome = recorded(() => store.carriers.list({ archived: true }), () => store.carriers.save(body));
          if (outcome === 'stale') throw new HttpError(409, 'La compagnia è cambiata. Aggiorna l’elenco e riprova.');
          if (outcome === 'missing') throw new HttpError(404, 'Compagnia non trovata.');
        } else if (method === 'PATCH' && code !== null) {
          const body = await parseBody(request);
          const outcome = recorded(() => store.carriers.list({ archived: true }), () => store.carriers.setArchived(code, body?.archived, body?.version));
          if (outcome === 'stale') throw new HttpError(409, 'La compagnia è cambiata. Aggiorna l’elenco e riprova.');
          if (outcome === 'missing') throw new HttpError(404, 'Compagnia non trovata.');
        } else if (method !== 'GET' || code !== null) {
          throw new HttpError(405, 'Metodo non supportato.');
        }
        json(response, 200, { carriers: store.carriers.list({ archived: true }) });
        return;
      }
      // Tabelle › Referenti, Piani sconto e campi della sintesi del paziente.
      if (url.pathname === '/api/tables/referrers' || url.pathname === '/api/tables/discount-plans') {
        const referrers = url.pathname.endsWith('referrers');
        const read = referrers ? () => store.referrals.referrers.list({ includeInactive: true }) : store.discountPlans.plans.list;
        if (method === 'PUT') {
          const body = await parseBody(request);
          const outcome = recorded(read, () => (referrers ? store.referrals.referrers : store.discountPlans.plans).save(body));
          if (outcome === 'stale') throw new HttpError(409, referrers ? 'Il referente è cambiato. Aggiorna l’elenco e riprova.' : 'Il piano sconto è cambiato. Aggiorna l’elenco e riprova.');
          if (outcome === 'missing') throw new HttpError(404, referrers ? 'Referente non trovato.' : 'Piano sconto non trovato.');
        } else if (method !== 'GET') {
          throw new HttpError(405, 'Metodo non supportato.');
        }
        json(response, 200, referrers ? { referrers: read() } : { plans: read() });
        return;
      }
      // Tabelle › Campi aggiuntivi del paziente (definizioni) e Campi obbligatori (regole con condizione).
      const patientFieldTable = /^\/api\/tables\/patient-(fields|required-fields)(?:\/([0-9a-f-]{36}))?$/.exec(url.pathname);
      if (patientFieldTable) {
        const [, kind, itemId] = patientFieldTable;
        const fields = store.patientFields;
        if (kind === 'fields') {
          if (method === 'PUT' && !itemId) {
            const body = await parseBody(request);
            const saved = applyInput(() => fields.definitions.save(body));
            response.auditChanges = { patientField: [body?.id ? saved.id : null, saved.name + ' (' + saved.type + ')'] };
          } else if (method === 'DELETE' && itemId) {
            const removed = applyInput(() => fields.definitions.remove(itemId, Number(url.searchParams.get('version'))));
            response.auditChanges = { patientField: [removed.name, null] };
          } else if (method !== 'GET' || itemId) {
            throw new HttpError(405, 'Metodo non supportato.');
          }
          json(response, 200, { fields: fields.definitions.list() });
          return;
        }
        if (method === 'POST' && !itemId) {
          const body = await parseBody(request);
          applyInput(() => fields.required.add(body));
          response.auditChanges = { requiredField: [null, [body.field, body.condition ?? 'always', body.conditionValue ?? ''].filter(Boolean).join(':')] };
        } else if (method === 'DELETE' && itemId) {
          const rule = fields.required.list().find(item => item.id === itemId);
          applyInput(() => fields.required.remove(itemId));
          response.auditChanges = { requiredField: [rule ? rule.field + ':' + rule.condition : itemId, null] };
        } else if (method !== 'GET' || itemId) {
          throw new HttpError(405, 'Metodo non supportato.');
        }
        json(response, 200, { rules: fields.required.list() });
        return;
      }
      if (url.pathname === '/api/tables/patient-summary') {
        if (method === 'PUT') {
          const body = await parseBody(request);
          const before = store.patientTools.summary();
          const outcome = applyInput(() => store.patientTools.saveSummary(body));
          if (outcome === 'stale') throw new HttpError(409, 'Le impostazioni della sintesi sono cambiate. Aggiorna e riprova.');
          response.auditChanges = { fields: [before.fields.join(','), store.patientTools.summary().fields.join(',')] };
        } else if (method !== 'GET') {
          throw new HttpError(405, 'Metodo non supportato.');
        }
        json(response, 200, store.patientTools.summary());
        return;
      }
      const recallRule = /^\/api\/tables\/recall-rules(?:\/([^/]+))?$/.exec(url.pathname);
      if (recallRule) {
        if (!auth) throw new HttpError(403, 'Operazione non consentita per il tuo ruolo.');
        let code = null;
        try {
          if (recallRule[1] !== undefined) code = decodeURIComponent(recallRule[1]);
        } catch {
          throw new HttpError(400, 'Percorso non valido.');
        }
        if (method === 'PUT' && code === null) {
          const body = await parseBody(request);
          const outcome = applyInput(() => store.recalls.rules.save(body));
          if (outcome === 'stale') throw new HttpError(409, 'La regola è cambiata. Aggiorna l’elenco e riprova.');
          if (outcome === 'missing') throw new HttpError(404, 'Regola non trovata.');
        } else if (method === 'DELETE' && code !== null) {
          const body = await parseBody(request);
          const outcome = applyInput(() => store.recalls.rules.remove(code, body?.version));
          if (outcome === 'stale') throw new HttpError(409, 'La regola è cambiata. Aggiorna l’elenco e riprova.');
          if (outcome === 'missing') throw new HttpError(404, 'Regola non trovata.');
        } else if (method !== 'GET' || code !== null) {
          throw new HttpError(405, 'Metodo non supportato.');
        }
        json(response, 200, { rules: store.recalls.rules.list() });
        return;
      }
      const priceTool = /^\/api\/tables\/price-tools\/(preview|apply)$/.exec(url.pathname);
      if (priceTool) {
        if (!auth) throw new HttpError(403, 'Operazione non consentita per il tuo ruolo.');
        if (method !== 'POST') throw new HttpError(405, 'Metodo non supportato.');
        const body = await parseBody(request, 65_536);
        json(response, 200, recorded(catalogRows, () => store.account.adjustPrices(body, { apply: priceTool[1] === 'apply', actor: user?.sub })));
        return;
      }
      const procedureImport = /^\/api\/tables\/procedure-import\/(preview|apply)$/.exec(url.pathname);
      if (procedureImport) {
        if (!auth) throw new HttpError(403, 'Operazione non consentita per il tuo ruolo.');
        if (method !== 'POST') throw new HttpError(405, 'Metodo non supportato.');
        const body = await parseBody(request, 131_072);
        json(response, 200, recorded(catalogRows, () => store.account.importProcedures(body, {
          apply: procedureImport[1] === 'apply', exportLabels: label => ['pt-PT', 'pt-AO'].map(tag => translate(tag, label)),
          actor: user?.sub,
        })));
        return;
      }
      if (url.pathname === '/api/tables/procedures.csv') {
        if (!auth) throw new HttpError(403, 'Operazione non consentita per il tuo ruolo.');
        if (method !== 'GET') throw new HttpError(405, 'Metodo non supportato.');
        const quote = raw => {
          const text = /^[=+\-@\t\r]/.test(raw) ? "'" + raw : raw;
          return /[";\r\n]/.test(text) ? '"' + text.replaceAll('"', '""') + '"' : text;
        };
        const lines = ['\uFEFF' + [translate(language, 'Codice'), translate(language, 'Descrizione'), translate(language, 'Prezzo (EUR)'), translate(language, 'Attiva')].join(';')];
        for (const item of store.account.listProcedures({ includeInactive: true })) {
          const cents = String(item.priceCents).padStart(3, '0');
          lines.push([quote(item.code), quote(translate(language, item.label)), cents.slice(0, -2) + ',' + cents.slice(-2), translate(language, item.active ? 'Sì' : 'No')].join(';'));
        }
        response.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="listino.csv"' });
        response.end(lines.join('\r\n') + '\r\n');
        return;
      }
      const historyMatch = procedureHistoryPath.exec(url.pathname);
      if (historyMatch) {
        if (!auth) throw new HttpError(403, 'Operazione non consentita per il tuo ruolo.');
        const [, code] = historyMatch;
        if (method === 'POST') {
          const body = await parseBody(request);
          json(response, 200, recorded(catalogRows, () => store.account.restoreProcedureRevision(code, body, user?.sub)));
        } else if (method === 'GET') {
          const cursor = url.searchParams.get('before');
          json(response, 200, applyInput(() => store.account.procedureHistory(code, cursor === null ? null : Number(cursor))));
        } else {
          throw new HttpError(405, 'Metodo non supportato.');
        }
        return;
      }
      const catalogMatch = procedureCatalogPath.exec(url.pathname);
      if (catalogMatch) {
        if (!auth) throw new HttpError(403, 'Operazione non consentita per il tuo ruolo.');
        const [, encodedCode] = catalogMatch;
        if (!encodedCode && method === 'POST') {
          const body = await parseBody(request);
          recorded(catalogRows, () => store.account.createProcedure(body, user?.sub));
        } else if (encodedCode && ['PATCH', 'DELETE', 'PUT'].includes(method)) {
          let code;
          try {
            code = decodeURIComponent(encodedCode);
          } catch {
            throw new HttpError(400, 'Percorso non valido.');
          }
          const body = await parseBody(request);
          recorded(catalogRows, () => {
            if (method === 'PATCH') return store.account.updateProcedure(code, body, user?.sub);
            if (method === 'DELETE') return store.account.removeProcedure(code, body.version, user?.sub);
            return store.account.restoreProcedure(code, body.version, user?.sub);
          });
        } else if (encodedCode || method !== 'GET') {
          throw new HttpError(405, 'Metodo non supportato.');
        }
        json(response, method === 'POST' ? 201 : 200, {
          procedures: store.account.listProcedures({
            includeVersion: true, includeCategory: true, includeInactive: url.searchParams.get('include') === 'inactive',
          }),
        });
        return;
      }
      if (url.pathname === '/api/patients/options') {
        if (method !== 'GET') throw new HttpError(405, 'Metodo non supportato.');
        json(response, 200, {
          providers: store.availability.providers().map(({ id, name, role, active }) => ({ id, name, role, active })),
          billingTypes: store.studio.definitions.list('billing-type', { includeInactive: true }),
          referrers: store.referrals.referrers.list(),
          discountPlans: store.discountPlans.plans.list().filter(plan => plan.active),
          requiredFields: store.patientFields.required.list(),
        });
        return;
      }
      // Cambio di stato in blocco (FormPatientStatusTool): anteprima dei pazienti senza visite, poi applicazione.
      if (url.pathname === '/api/patients/status-tool') {
        if (method !== 'POST') throw new HttpError(405, 'Metodo non supportato.');
        const body = await parseBody(request);
        if (body?.action === 'preview') {
          json(response, 200, { patients: applyInput(() => store.patientTools.statusCandidates(body.since)) });
          return;
        }
        if (body?.action !== 'apply') throw new HttpError(400, 'Azione dello strumento non valida.');
        const result = applyInput(() => store.patientTools.applyStatus(body, user));
        response.auditChanges = { status: [null, body.status], patients: [null, result.changed.length] };
        json(response, 200, result);
        return;
      }
      if (url.pathname === '/api/patients') {
        if (method === 'GET') {
          const query = (url.searchParams.get('q') ?? '').trim();
          if (query.length > 120 || /[\u0000-\u001f\u007f]/.test(query)) {
            throw new HttpError(400, 'Inserisci un testo di ricerca valido di massimo 120 caratteri.');
          }
          const extended = url.searchParams.get('include') === 'registration';
          const status = url.searchParams.get('status') ?? 'active';
          const page = Number(url.searchParams.get('page') ?? 1);
          const filters = {};
          for (const [name, maximum] of Object.entries({
            firstName: 60, lastName: 60, phone: 40, address: 140, city: 80, postalCode: 20,
            reference: 32, birthDate: 10, email: 160, billingTypeId: 64, siteId: 64, patientClassId: 64, invoice: 40,
          })) {
            const value = (url.searchParams.get(name) ?? '').trim();
            if (value.length > maximum || /[\u0000-\u001f\u007f]/.test(value)) {
              throw new HttpError(400, 'Filtri di ricerca non validi.');
            }
            filters[name] = value;
          }
          const guarantorParam = url.searchParams.get('guarantor');
          if (guarantorParam !== null && !['0', '1', 'true', 'false'].includes(guarantorParam)) {
            throw new HttpError(400, 'Filtri di ricerca non validi.');
          }
          const guarantor = guarantorParam === '1' || guarantorParam === 'true';
          if (!['active', 'inactive', 'archived', 'deceased', 'all'].includes(status) || !Number.isSafeInteger(page) || page < 1 || page > 10000) {
            throw new HttpError(400, 'Filtri paziente non validi.');
          }
          const { patients, hasMore } = applyInput(() => store.patientRegistry.search(query, { status, page, extended, filters, guarantor }));
          json(response, 200, { patients, ...(extended && { hasMore }) });
          return;
        }
        if (method === 'POST') {
          const body = await parseBody(request);
          requireFilled(store, body);
          const patient = applyInput(() => store.patientRegistry.register(body, user));
          json(response, 201, { patient: url.searchParams.get('include') === 'registration' ? patient : store.patients.get(patient.id) });
          return;
        }
        throw new HttpError(405, 'Metodo non supportato.');
      }
      const chartViewsMatch = chartViewsPath.exec(url.pathname);
      if (chartViewsMatch) {
        const [, viewId] = chartViewsMatch;
        const { chartViews } = store;
        let id;
        if (viewId && method === 'PATCH') {
          const body = await parseBody(request);
          id = recorded(chartViews.list, () => chartViews.change(viewId, body));
        } else if (viewId && method === 'DELETE') id = recorded(chartViews.list, () => chartViews.remove(viewId));
        else if (!viewId && method === 'POST') {
          const body = await parseBody(request);
          id = recorded(chartViews.list, () => chartViews.add(body));
        } else if (viewId || method !== 'GET') throw new HttpError(405, 'Metodo non supportato.');
        json(response, method === 'POST' ? 201 : 200, { ...(id && { id }), views: chartViews.list() });
        return;
      }

      const toothChartMatch = toothChartPath.exec(url.pathname);
      if (toothChartMatch) {
        const [, id, area, markId] = toothChartMatch;
        const { toothChart } = store;
        const operation = { 'PUT layout': toothChart.setLayout, 'POST marks': toothChart.addMark,
          'PATCH marks/': (patientId, body) => toothChart.recolorMark(patientId, markId, body),
          'DELETE marks/': patientId => toothChart.removeMark(patientId, markId, user) }[method + ' ' + area + (markId ? '/' : '')];
        const reading = method === 'GET' && area === 'odontogram' && !markId;
        if (!operation && !reading) throw new HttpError(405, 'Metodo non supportato.');
        if (!store.patients.get(id)) throw new HttpError(404, 'Paziente non trovato.');
        if (reading) {
          const date = url.searchParams.get('date') ?? '';
          const time = /^\d{4}-\d{2}-\d{2}$/.test(date) ? Date.parse(date + 'T00:00:00Z') : NaN;
          if (!Number.isFinite(time) || new Date(time).toISOString().slice(0, 10) !== date) throw new HttpError(400, 'Indica una data valida.');
          json(response, 200, odontogramAt(id, date));
          return;
        }
        const body = method === 'DELETE' ? null : await parseBody(request, 16_384);
        recorded(() => toothChart.rows(id), () => operation(id, body, user));
        json(response, method === 'POST' ? 201 : 200, clinicalChart(id));
        return;
      }

      const procedureLinksMatch = procedureLinksPath.exec(url.pathname);
      if (procedureLinksMatch) {
        const [, id] = procedureLinksMatch;
        if (method !== 'POST') throw new HttpError(405, 'Metodo non supportato.');
        if (!store.patients.get(id)) throw new HttpError(404, 'Paziente non trovato.');
        const body = await parseBody(request, 16_384);
        recorded(() => chartRows(id), () => store.clinical.changeLinks(id, body, user));
        json(response, 200, clinicalChart(id));
        return;
      }

      const examTemplatesMatch = examTemplatesPath.exec(url.pathname);
      if (examTemplatesMatch) {
        const [, templateId] = examTemplatesMatch;
        const { examSheets } = store;
        if (templateId ? method !== 'PUT' : !['GET', 'POST'].includes(method)) throw new HttpError(405, 'Metodo non supportato.');
        let id;
        if (method !== 'GET') {
          const body = await parseBody(request, 65_536);
          id = recorded(examSheets.templates, () => examSheets.saveTemplate(templateId ?? null, body));
        }
        json(response, method === 'POST' ? 201 : 200, { ...(id && { id }), templates: examSheets.templates() });
        return;
      }

      const examSheetsMatch = examSheetsPath.exec(url.pathname);
      if (examSheetsMatch) {
        const [, id, sheetId] = examSheetsMatch;
        const { examSheets } = store;
        if (sheetId ? method !== 'PATCH' : !['GET', 'POST'].includes(method)) throw new HttpError(405, 'Metodo non supportato.');
        if (!store.patients.get(id)) throw new HttpError(404, 'Paziente non trovato.');
        let saved;
        if (method !== 'GET') {
          const body = await parseBody(request, 262_144);
          saved = recorded(() => examSheets.list(id).map(({ history: _history, ...sheet }) => sheet), () => sheetId ? examSheets.change(id, sheetId, body, user) : examSheets.add(id, body, user));
        }
        json(response, method === 'POST' ? 201 : 200, { ...(saved && { id: saved }), sheets: examSheets.list(id), templates: examSheets.templates() });
        return;
      }

      const clinicalSummaryMatch = clinicalSummaryPath.exec(url.pathname);
      if (clinicalSummaryMatch) {
        const [, id] = clinicalSummaryMatch;
        if (!['GET', 'PUT'].includes(method)) throw new HttpError(405, 'Metodo non supportato.');
        if (!store.patients.get(id)) throw new HttpError(404, 'Paziente non trovato.');
        if (method === 'PUT') {
          const body = await parseBody(request, 16_384);
          const before = store.careNotes.get(id);
          const saved = applyInput(() => store.careNotes.save(id, body, user));
          const audited = ({ treatmentNote, premedication, premedicationNote }) => ({ treatmentNote, premedication, premedicationNote });
          response.auditChanges = fieldChanges(audited(before), audited(saved));
          json(response, 200, { care: saved });
          return;
        }
        json(response, 200, clinicalSummary(id, permissions, timeZone));
        return;
      }

      const timelineMatch = timelinePath.exec(url.pathname);
      if (timelineMatch) {
        if (method !== 'GET') throw new HttpError(405, 'Metodo non supportato.');
        const [, id] = timelineMatch;
        if (!store.patients.get(id)) throw new HttpError(404, 'Paziente non trovato.');
        const types = Object.keys(timelinePermissions).filter(type => permissions.includes(timelinePermissions[type]));
        json(response, 200, { types: ['procedure', 'note', ...types],
          entries: store.timeline(id, types, { household: url.searchParams.get('household') === '1' }) });
        return;
      }

      const noteTemplatesMatch = clinicalNoteTemplatesPath.exec(url.pathname);
      if (noteTemplatesMatch) {
        const [, templateId] = noteTemplatesMatch;
        const templates = store.clinical.noteTemplates;
        if (templateId && method === 'PUT') {
          const body = await parseBody(request, 12_288);
          const result = recorded(() => templates.list(), () => templates.update(templateId, body));
          if (result === 'missing') throw new HttpError(404, 'Modello di nota non trovato.');
          if (result === 'stale') throw new HttpError(409, 'Il modello è cambiato. Ricarica i modelli prima di salvare.');
        } else if (!templateId && method === 'POST') {
          const body = await parseBody(request, 12_288);
          recorded(() => templates.list(), () => templates.create(body));
        } else if (templateId || method !== 'GET') {
          throw new HttpError(405, 'Metodo non supportato.');
        }
        json(response, method === 'POST' ? 201 : 200, { templates: templates.list() });
        return;
      }

      const validationMatch = clinicalValidationPath.exec(url.pathname);
      if (validationMatch && method === 'POST') {
        const [, patientId, noteId] = validationMatch;
        if (recorded(() => store.clinical.get(patientId).notes, () => store.clinical.validateNote(patientId, noteId, user)) === 'missing') throw new HttpError(404, 'Nota clinica non trovata.');
        json(response, 200, store.clinical.get(patientId));
        return;
      }

      // Scheda ortodontica (C07): righe per data con le colonne dello studio; colonne in Tabelle.
      const orthoMatch = orthoChartPath.exec(url.pathname);
      if (orthoMatch) {
        const [, patientId, rowId] = orthoMatch;
        if (rowId ? method !== 'PATCH' : method !== 'GET' && method !== 'POST') throw new HttpError(405, 'Metodo non supportato.');
        if (!store.patients.get(patientId)) throw new HttpError(404, 'Paziente non trovato.');
        response.auditTarget = patientId;
        if (method === 'GET') {
          json(response, 200, { ...store.orthoChart.chart(patientId),
            ...(permissions.includes('patients:read') && { patientFields: filledFields(store, patientId, 'ortho') }) });
          return;
        }
        const body = await parseBody(request);
        const actor = user?.name ?? 'Demo locale';
        const row = rowId ? store.orthoChart.updateRow(patientId, rowId, body, actor) : store.orthoChart.addRow(patientId, body, actor);
        json(response, rowId ? 200 : 201, { row, ...store.orthoChart.chart(patientId) });
        return;
      }
      const orthoColumnsMatch = orthoColumnsPath.exec(url.pathname);
      if (orthoColumnsMatch) {
        const [, columnId] = orthoColumnsMatch;
        if (columnId ? method !== 'PATCH' : method !== 'GET' && method !== 'POST') throw new HttpError(405, 'Metodo non supportato.');
        if (method === 'GET') {
          json(response, 200, { columns: store.orthoChart.columns() });
          return;
        }
        const body = await parseBody(request);
        const column = store.orthoChart.saveColumn({ ...body, id: columnId ?? undefined });
        json(response, columnId ? 200 : 201, { column, columns: store.orthoChart.columns() });
        return;
      }

      const laboratoryMatch = laboratoryPath.exec(url.pathname);
      if (laboratoryMatch) {
        const [, patientId, caseId] = laboratoryMatch;
        if (caseId ? method !== 'PATCH' : method !== 'GET' && method !== 'POST') {
          throw new HttpError(405, 'Metodo non supportato.');
        }
        if (!store.patients.get(patientId)) throw new HttpError(404, 'Paziente non trovato.');
        if (method !== 'GET') {
          const body = await parseBody(request);
          const actor = user?.name ?? 'Demo locale';
          const outcome = recorded(() => store.laboratory.list(patientId), () => caseId
            ? store.laboratory.change(patientId, caseId, body, actor)
            : store.laboratory.add(patientId, body, actor));
          if (outcome === 'missing') throw new HttpError(404, 'Caso di laboratorio non trovato.');
          if (outcome === 'stale') throw new HttpError(409, 'Lo stato del caso è cambiato. Aggiorna e riprova.');
        }
        const appointments = permissions.includes('agenda:read') ? store.listByPatient(patientId)
          .filter(visit => visit.status === 'scheduled')
          .map(({ id, startMinute }) => ({ id, startMinute })) : [];
        json(response, method === 'POST' ? 201 : 200, { cases: store.laboratory.list(patientId), appointments });
        return;
      }

      const recordsMatch = clinicalRecordsPath.exec(url.pathname);
      if (recordsMatch) {
        const [, id, kind, recordId] = recordsMatch;
        const allowed = recordId ? [kind === 'perio' ? 'PUT' : 'PATCH'] : ['GET', 'POST'];
        if (!allowed.includes(method)) throw new HttpError(405, 'Metodo non supportato.');
        if (!store.patients.get(id)) throw new HttpError(404, 'Paziente non trovato.');
        const actor = user?.name ?? 'Demo locale';
        if (method !== 'GET') {
          const body = await parseBody(request, 65_536);
          let outcome;
          try {
            outcome = recorded(() => store[kind].list(id), () => {
              if (kind === 'perio') return recordId ? store.perio.edit(id, recordId, body) : store.perio.add(id, body, actor);
              if (kind === 'problems') return recordId ? store.problems.setStatus(id, recordId, body) : store.problems.add(id, body, actor);
              if (kind === 'medications') return recordId ? store.medications.setStatus(id, recordId, body) : store.medications.add(id, body, actor);
              return recordId ? store.prescriptions.cancel(id, recordId, body) : store.prescriptions.add(id, body, actor);
            });
          } catch (error) {
            if (error instanceof AllergyWarning) throw new HttpError(409, error.message, { allergyMatches: error.matches });
            throw error;
          }
          if (outcome === 'missing') throw new HttpError(404, kind === 'perio' ? 'Esame parodontale non trovato.'
            : kind === 'problems' ? 'Problema non trovato.' : kind === 'medications' ? 'Farmaco non trovato.' : 'Prescrizione non trovata.');
          if (outcome === 'stale') throw new HttpError(409, 'Il record è cambiato o è già annullato. Ricarica e riprova.');
        }
        json(response, method === 'POST' ? 201 : 200, kind === 'perio'
          ? { exams: store.perio.list(id) }
          : kind === 'problems' ? { problems: store.problems.list(id), suggestions: store.problems.suggestions() }
          : kind === 'medications' ? { medications: store.medications.list(id) }
          : { prescriptions: store.prescriptions.list(id), drugs: store.prescriptions.drugs() });
        return;
      }

      const toothMatch = toothHistoryPath.exec(url.pathname);
      if (toothMatch) {
        if (method !== 'GET') throw new HttpError(405, 'Metodo non supportato.');
        const [, id, number] = toothMatch;
        if (!store.patients.get(id)) throw new HttpError(404, 'Paziente non trovato.');
        const history = applyInput(() => store.clinical.toothHistory(id, number));
        const problems = store.problems.list(id).filter(problem => problem.tooth === number);
        json(response, 200, { ...history, problems });
        return;
      }

      const procedureVoid = procedureVoidPath.exec(url.pathname);
      if (procedureVoid) {
        const [, id, procedureId] = procedureVoid;
        if (method !== 'PATCH') throw new HttpError(405, 'Metodo non supportato.');
        if (!store.patients.get(id)) throw new HttpError(404, 'Paziente non trovato.');
        const body = await parseBody(request);
        // Da eseguire → eseguita, oppure annullamento con motivazione.
        const outcome = recorded(() => chartRows(id), () => body.action === 'complete'
          ? store.clinical.completeProcedure(id, procedureId, body, user) : store.clinical.voidProcedure(id, procedureId, body, user));
        if (outcome === 'missing') throw new HttpError(404, 'Prestazione non trovata.');
        if (outcome === 'not-planned') throw new HttpError(409, 'La prestazione non è più da eseguire: aggiorna la Cartella.');
        if (outcome === 'charged') throw new HttpError(409, 'La prestazione è già addebitata: storna prima l’addebito in Contabilità.');
        if (outcome === 'not-editable') throw new HttpError(409, 'La prestazione viene da un’importazione o da una visita registrata prima del collegamento al piano e non si annulla dalla Cartella.');
        if (outcome === 'voided-already') throw new HttpError(409, 'La prestazione è già annullata.');
        json(response, 200, clinicalChart(id));
        return;
      }

      const clinicalMatch = clinicalPath.exec(url.pathname);
      if (clinicalMatch) {
        const [, id, area = ''] = clinicalMatch;
        const change = clinicalWrites.get(method + ':' + area);
        if (!change && (method !== 'GET' || area)) throw new HttpError(405, 'Metodo non supportato.');
        if (!store.patients.get(id)) throw new HttpError(404, 'Paziente non trovato.');
        if (change) {
          const body = await parseBody(request, 16_384);
          const before = change === 'updateProfile' ? store.clinical.get(id).profile : null;
          const outcome = recorded(() => before ? [] : chartRows(id), () => store.clinical[change](id, body, user));
          if (change === 'updateProfile' && !outcome) {
            throw new HttpError(409, 'L’anamnesi è cambiata. Ricarica la cartella prima di salvare.');
          }
          if (before) response.auditChanges = fieldChanges(before, store.clinical.get(id).profile);
        }
        const chart = clinicalChart(id);
        if (method === 'GET' && url.searchParams.get('include') === 'catalog') {
          chart.catalog = store.account.listProcedures({ pricing: { patientId: id } });
          chart.providers = store.availability.list(0, 0).providers.filter(item => item.active !== false);
        }
        json(response, method === 'POST' ? 201 : 200, chart);
        return;
      }

      const completedCharge = completedChargePath.exec(url.pathname);
      if (completedCharge && method === 'POST') {
        const [, patientId] = completedCharge;
        const { id } = await parseBody(request);
        if (typeof id !== 'string' || !recordId.test(id)) {
          throw new HttpError(400, 'Identificativo della prestazione non valido.');
        }
        recorded(() => accountRows(patientId), () => store.workflow.charge(patientId, id));
        const account = store.account.get(patientId, { includeAllocations: (url.searchParams.get('include') ?? '').split(',').includes('allocations'),
          includeSummary: (url.searchParams.get('include') ?? '').split(',').includes('summary') });
        json(response, 200, { ...account, pendingCharges: store.workflow.pendingCharges(patientId) });
        return;
      }

      const entryMatch = accountEntryPath.exec(url.pathname);
      if (entryMatch) {
        const [, id, entryId, action] = entryMatch;
        if (action === 'history' && method === 'GET') {
          json(response, 200, store.account.entryHistory(id, entryId));
        } else if (action === 'not-performed' && method === 'POST') {
          const body = await parseBody(request);
          const result = recorded(() => accountRows(id), () => store.account.notPerformed(id, entryId, body));
          json(response, 201, { ...result, account: store.account.get(id, { includeAllocations: true, includeSummary: true }) });
        } else if (!action && method === 'PATCH') {
          const body = await parseBody(request);
          const entry = recorded(() => accountRows(id), () => store.account.update(id, entryId, body));
          json(response, 200, { entry, account: store.account.get(id, { includeAllocations: true, includeSummary: true }) });
        } else throw new HttpError(405, 'Metodo non supportato.');
        return;
      }

      if (url.pathname === '/api/account/repeating-charges/post') {
        if (method !== 'POST') throw new HttpError(405, 'Metodo non supportato.');
        const posted = store.account.tools.postRepeating();
        json(response, 201, { posted });
        return;
      }

      const orthoCaseMatch = orthoCasesPath.exec(url.pathname);
      if (orthoCaseMatch) {
        const [, id, caseId, chargePath] = orthoCaseMatch;
        if (!store.patients.get(id)) throw new HttpError(404, 'Paziente non trovato.');
        const ortho = store.account.orthoCases;
        const rows = () => ortho.list(id).map(({ charges, ...item }) => item);
        if (!caseId && method === 'GET') {
          json(response, 200, { cases: ortho.list(id) });
        } else if (!caseId && method === 'POST') {
          const body = await parseBody(request);
          response.auditTarget = recorded(rows, () => ortho.create(id, body));
          json(response, 201, { cases: ortho.list(id) });
        } else if (caseId && !chargePath && method === 'PATCH') {
          const body = await parseBody(request);
          recorded(rows, () => ortho.change(id, caseId, body));
          json(response, 200, { cases: ortho.list(id) });
        } else if (caseId && chargePath && method === 'POST') {
          const body = await parseBody(request);
          recorded(() => [...accountRows(id), ...rows()], () => ortho.charge(id, caseId, body));
          json(response, 201, { cases: ortho.list(id), account: store.account.get(id, { includeAllocations: true, includeSummary: true }) });
        } else throw new HttpError(405, 'Metodo non supportato.');
        return;
      }

      const toolsMatch = accountToolsPath.exec(url.pathname);
      if (toolsMatch) {
        const [, id, resource, sub] = toolsMatch;
        const patient = store.patients.get(id);
        if (!patient) throw new HttpError(404, 'Paziente non trovato.');
        const tools = store.account.tools;
        const fullAccount = () => store.account.get(id, { includeAllocations: true, includeSummary: true });
        const write = async (operation, status = 201) => {
          const body = await parseBody(request);
          const result = recorded(() => accountRows(id), () => operation(body));
          json(response, status, { result, account: fullAccount() });
        };
        if (resource === 'quick-charges' && !sub && method === 'GET') {
          json(response, 200, { quickCharges: tools.quickCharges() });
        } else if (resource === 'quick-charges' && !sub && method === 'POST') {
          await write(body => tools.quickCharge(id, body, (code, context) => store.account.findActiveProcedure(code, context)));
        } else if (resource === 'repeating-charges' && !sub && method === 'GET') {
          json(response, 200, { charges: tools.listRepeating(id) });
        } else if (resource === 'repeating-charges' && !sub && method === 'POST') {
          const body = await parseBody(request);
          tools.createRepeating(id, body);
          json(response, 201, { charges: tools.listRepeating(id) });
        } else if (resource === 'repeating-charges' && sub === 'post' && method === 'POST') {
          await write(() => tools.postRepeating(id));
        } else if (resource === 'repeating-charges' && sub && sub !== 'post' && method === 'PATCH') {
          const body = await parseBody(request);
          const outcome = tools.stopRepeating(id, sub, body);
          if (outcome === 'missing') throw new HttpError(404, 'Addebito ricorrente non trovato.');
          if (outcome === 'stale') throw new HttpError(409, 'L’addebito ricorrente è cambiato. Aggiorna e riprova.');
          json(response, 200, { charges: tools.listRepeating(id) });
        } else if (resource === 'payments' && !sub && method === 'POST') {
          await write(body => tools.splitPayment(id, body));
        } else if (resource === 'prepayments' && !sub && method === 'GET') {
          json(response, 200, tools.prepayments(id));
        } else if (resource === 'prepayments' && !sub && method === 'POST') {
          await write(body => tools.applyPrepayments(id, body ?? {}), 200);
        } else if (resource === 'walkout' && !sub && method === 'GET') {
          const date = url.searchParams.get('date') ?? studioToday(store.studio.settings.get().timeZone);
          json(response, 200, { ...applyInput(() => tools.walkout(id, date, store.account.get(id))),
            patient: { firstName: patient.firstName, lastName: patient.lastName } });
        } else if (resource === 'statement-email' && !sub && method === 'POST') {
          const body = await parseBody(request);
          const statement = applyInput(() => body?.unpaidOnly
            ? store.account.tools.limitedStatement(store.account.get(id), { from: body?.from, to: body?.to, unpaidOnly: true })
            : store.account.statement(id, { from: body?.from, to: body?.to }));
          const note = typeof body?.note === 'string' ? body.note.trim().slice(0, 500) : '';
          communications.requireSender('email');
          const address = communications.patientAddress(store.patientRegistry.get(id), 'email');
          const euro = cents => (Number(cents) / 100).toFixed(2).replace('.', ',') + ' €';
          const lines = [(body.unpaidOnly ? 'Addebiti non pagati' : 'Estratto conto') + ` dal ${statement.from} al ${statement.to}`,
            `${patient.firstName} ${patient.lastName}`, ''];
          if (!body.unpaidOnly) lines.push('Saldo iniziale: ' + euro(statement.openingCents));
          for (const entry of statement.entries) {
            lines.push(`${entry.date} · ${entry.label} · ${entry.kind === 'debit' ? '' : '-'}${euro(body.unpaidOnly ? entry.openCents : entry.amountCents)}`);
          }
          lines.push('', body.unpaidOnly ? 'Totale da pagare: ' + euro(statement.totalCents) : 'Saldo finale: ' + euro(statement.closingCents));
          if (note) lines.push('', note);
          store.messages.send(id, { kind: 'reply', channel: 'email', address, subject: 'Estratto conto', text: lines.join('\n') },
            user?.name ?? 'Demo locale');
          json(response, 201, { sent: true, address });
        } else throw new HttpError(405, 'Metodo non supportato.');
        return;
      }

      const familyMatch = accountFamilyPath.exec(url.pathname);
      if (familyMatch) {
        const [, id, resource] = familyMatch;
        if (!store.patients.get(id)) throw new HttpError(404, 'Paziente non trovato.');
        const family = store.account.family;
        if (resource === 'transfers' && method === 'POST') {
          const body = await parseBody(request);
          const target = typeof body?.toPatientId === 'string' ? body.toPatientId : null;
          const result = recorded(() => [...accountRows(id), ...(target ? accountRows(target) : [])], () => store.account.transfer(id, body));
          json(response, 201, { ...result, account: store.account.get(id, { includeAllocations: true, includeSummary: true }) });
        } else if (resource === 'financial-note' && method === 'GET') {
          json(response, 200, family.getNote(id));
        } else if (resource === 'financial-note' && method === 'PUT') {
          const body = await parseBody(request);
          const before = family.getNote(id);
          const saved = family.saveNote(id, body);
          response.auditChanges = fieldChanges({ note: before.note, urgentNote: before.urgentNote }, { note: saved.note, urgentNote: saved.urgentNote });
          json(response, 200, saved);
        } else if (resource === 'communications' && method === 'GET') {
          json(response, 200, family.communications(id, { household: url.searchParams.get('household') === '1',
            automated: url.searchParams.get('automated') === '1' }));
        } else if (resource === 'super-family' && method === 'GET') {
          json(response, 200, { superFamily: family.superFamily(id) });
        } else throw new HttpError(405, 'Metodo non supportato.');
        return;
      }

      const adjustmentsMatch = accountAdjustmentsPath.exec(url.pathname);
      if (adjustmentsMatch) {
        if (method !== 'POST') throw new HttpError(405, 'Metodo non supportato.');
        const [, id] = adjustmentsMatch;
        const body = await parseBody(request);
        const created = recorded(() => accountRows(id), () => store.account.addAdjustments(id, body));
        json(response, 201, { entries: created, account: store.account.get(id, { includeAllocations: true, includeSummary: true }) });
        return;
      }

      const reverseMatch = accountReversePath.exec(url.pathname);
      if (reverseMatch) {
        if (method !== 'POST') throw new HttpError(405, 'Metodo non supportato.');
        const [, id, entryId] = reverseMatch;
        const body = await parseBody(request);
        const entry = recorded(() => accountRows(id), () => store.account.reverse(id, entryId, body));
        json(response, 201, { entry, account: store.account.get(id, { includeAllocations: true, includeSummary: true }) });
        return;
      }

      const fatturaPa = fatturaPaPath.exec(url.pathname);
      if (fatturaPa) {
        const [, id, invoiceId] = fatturaPa;
        if (method !== 'GET') throw new HttpError(405, 'Metodo non supportato.');
        if (!store.patients.get(id)) throw new HttpError(404, 'Paziente non trovato.');
        const invoice = store.account.invoices.get(id, invoiceId);
        if (!invoice) throw new HttpError(404, 'Fattura non trovata.');
        const credit = url.searchParams.get('nota') === 'credito';
        let xml;
        let filename;
        try {
          const studio = requireStudio(store.studio.profile.invoiceIssuer(studioFromEnv(process.env)), { demoAllowed: !auth });
          xml = fatturaPaXml(invoice, studio, { credit });
          filename = fatturaPaFilename(studio, transmissionSequence(documentNumber(invoice, credit)));
        } catch (error) {
          if (error instanceof FatturaPaError) throw new HttpError(409, error.message);
          throw error;
        }
        response.writeHead(200, {
          'Content-Type': 'application/xml; charset=utf-8',
          'Content-Disposition': 'attachment; filename="' + filename + '"',
          'Cache-Control': 'no-store',
        });
        response.end(xml);
        return;
      }

      const invoicesMatch = invoicesPath.exec(url.pathname);
      if (invoicesMatch) {
        const [, id, invoiceId] = invoicesMatch;
        if (!store.patients.get(id)) throw new HttpError(404, 'Paziente non trovato.');
        try {
          if (method === 'POST' && !invoiceId) {
            const body = await parseBody(request);
            recorded(() => store.account.invoices.list(id).invoices, () => store.account.invoices.create(id, body));
          } else if (method === 'PATCH' && invoiceId) {
            const body = await parseBody(request);
            const outcome = recorded(() => store.account.invoices.list(id).invoices, () => store.account.invoices.void(id, invoiceId, body));
            if (outcome === 'missing') throw new HttpError(404, 'Fattura non trovata.');
            if (outcome === 'stale') throw new HttpError(409, 'La fattura è cambiata o è già annullata. Aggiorna e riprova.');
          } else if (method !== 'GET' || invoiceId) {
            throw new HttpError(405, 'Metodo non supportato.');
          }
        } catch (error) {
          if (error instanceof InvoiceError) throw new HttpError(error.status, error.message);
          throw error;
        }
        json(response, method === 'POST' ? 201 : 200, store.account.invoices.list(id));
        return;
      }

      const plansMatch = paymentPlansPath.exec(url.pathname);
      if (plansMatch) {
        const [, id, planId] = plansMatch;
        if (!store.patients.get(id)) throw new HttpError(404, 'Paziente non trovato.');
        try {
          if (method === 'POST' && !planId) {
            const body = await parseBody(request);
            recorded(() => store.account.paymentPlans.list(id), () => store.account.paymentPlans.create(id, body));
          } else if (method === 'PATCH' && planId) {
            const body = await parseBody(request);
            const outcome = recorded(() => store.account.paymentPlans.list(id), () => store.account.paymentPlans.close(id, planId, body?.version));
            if (outcome === 'missing') throw new HttpError(404, 'Piano di rateizzazione non trovato.');
            if (outcome === 'stale') throw new HttpError(409, 'Il piano è cambiato. Aggiorna e riprova.');
          } else if (method !== 'GET' || planId) {
            throw new HttpError(405, 'Metodo non supportato.');
          }
        } catch (error) {
          if (error instanceof PaymentPlanError) throw new HttpError(error.status, error.message);
          throw error;
        }
        json(response, method === 'POST' ? 201 : 200, { plans: store.account.paymentPlans.list(id),
          options: store.account.paymentPlans.options(id) });
        return;
      }

      if (url.pathname === '/api/account/statements') {
        const batches = store.account.statementBatches;
        if (method === 'POST') {
          const body = await parseBody(request);
          const batch = applyInput(() => batches.create(body, user));
          response.auditTarget = batch.id;
          json(response, 201, { batch });
        } else if (method === 'GET') {
          const id = url.searchParams.get('batch');
          const to = url.searchParams.get('to');
          if (id !== null) {
            if (!recordId.test(id)) throw new HttpError(400, 'Identificativo del lotto non valido.');
            response.auditTarget = id;
            json(response, 200, { batch: batches.get(id) });
          } else if (to !== null) {
            json(response, 200, applyInput(() => batches.preview({
              to, query: url.searchParams.get('query') ?? '', offset: Number(url.searchParams.get('offset') ?? 0),
            })));
          } else json(response, 200, { batches: batches.list() });
        } else throw new HttpError(405, 'Metodo non supportato.');
        return;
      }

      if (url.pathname === '/api/account/daily-close') {
        const closes = store.account.dailyClose;
        if (method === 'POST') {
          const body = await parseBody(request);
          const day = applyInput(() => closes.create(body, user));
          response.auditChanges = fieldChanges({}, { date: day.date });
          json(response, 201, { day });
        } else if (method === 'GET') {
          json(response, 200, { day: applyInput(() => closes.get(url.searchParams.get('date'))) });
        } else throw new HttpError(405, 'Metodo non supportato.');
        return;
      }

      const householdPaymentMatch = householdPaymentPath.exec(url.pathname);
      if (householdPaymentMatch) {
        const [, id, paymentId] = householdPaymentMatch;
        if (!store.patients.get(id)) throw new HttpError(404, 'Paziente non trovato.');
        const householdPayments = store.account.householdPayments;
        if (method === 'GET' && !paymentId) {
          json(response, 200, {
            householdVersion: store.patientHouseholds.get(id)?.version ?? null,
            payments: householdPayments.list(id),
          });
        } else if (method === 'POST') {
          const body = await parseBody(request);
          const payment = applyInput(() => paymentId
            ? householdPayments.reverse(id, paymentId, body, studioToday(timeZone))
            : householdPayments.create(id, body, store.patientHouseholds.get, user));
          response.auditChanges = fieldChanges({}, { householdPayment: payment.number, reversed: Boolean(payment.reversedAt) });
          json(response, paymentId ? 200 : 201, { payment });
        } else throw new HttpError(405, 'Metodo non supportato.');
        return;
      }

      const statementMatch = accountStatementPath.exec(url.pathname);
      if (statementMatch) {
        if (method !== 'GET') throw new HttpError(405, 'Metodo non supportato.');
        const [, id] = statementMatch;
        if (!store.patients.get(id)) throw new HttpError(404, 'Paziente non trovato.');
        const selected = url.searchParams.get('entries');
        const unpaidOnly = url.searchParams.get('unpaid') === '1';
        const statement = applyInput(() => selected || unpaidOnly
          ? store.account.tools.limitedStatement(store.account.get(id), { from: url.searchParams.get('from'), to: url.searchParams.get('to'),
            entryIds: selected ? selected.split(',') : undefined, unpaidOnly })
          : store.account.statement(id, { from: url.searchParams.get('from'), to: url.searchParams.get('to') }));
        // Estratto intestato al garante del nucleo in vigore alla data finale.
        json(response, 200, { ...statement, recipient: store.statementRecipient(id, statement.to) });
        return;
      }

      const allocationMatch = accountAllocationsPath.exec(url.pathname);
      if (allocationMatch && method === 'PUT') {
        const [, id] = allocationMatch;
        const body = await parseBody(request);
        recorded(() => store.account.allocations.list(id).map(row => ({ ...row, id: row.paymentId + ':' + row.debitId })),
          () => store.account.allocations.apply(id, body));
        json(response, 200, store.account.get(id, { includeAllocations: true, includeSummary: true }));
        return;
      }

      const patientModuleMatch = patientModulePath.exec(url.pathname);
      if (patientModuleMatch) {
        const [, id, module] = patientModuleMatch;
        if (!store.patients.get(id)) throw new HttpError(404, 'Paziente non trovato.');

        if (module === 'account') {
          if (method === 'GET' && url.searchParams.get('view') === 'household') {
            let range;
            if (url.searchParams.has('from') || url.searchParams.has('to')) {
              const { date: from } = requestDate(url.searchParams.get('from'));
              const { date: to } = requestDate(url.searchParams.get('to'));
              if (to < from || to > studioToday(timeZone)) throw new HttpError(400, 'Scegli un intervallo contabile valido.');
              range = { from, to };
            }
            json(response, 200, { household: store.householdAccount(id, range) });
            return;
          }
          if (method === 'POST') {
            const body = await parseBody(request);
            recorded(() => accountRows(id), () => store.account.add(id, body));
          } else if (method !== 'GET') {
            throw new HttpError(405, 'Metodo non supportato.');
          }
          const include = (url.searchParams.get('include') ?? '').split(',');
          const account = store.account.get(id, { includeAllocations: include.includes('allocations'), includeSummary: include.includes('summary') });
          if (method === 'GET' && include.includes('procedures')) {
            account.procedures = store.account.listProcedures({ pricing: { patientId: id } });
            account.feeSchedule = store.account.feeSchedules.applies(id, null);
            if (permissions.includes('patients:read')) account.patientFields = filledFields(store, id, 'account');
            account.pendingCharges = store.workflow.pendingCharges(id);
          }
          json(response, method === 'POST' ? 201 : 200, account);
          return;
        }

        if (method === 'GET') {
          const historyId = url.searchParams.get('history');
          if (historyId !== null) {
            const revisions = store.treatment.history(id, historyId);
            if (!revisions) throw new HttpError(404, 'Piano di cura non trovato.');
            json(response, 200, { revisions });
            return;
          }
          const snapshotsId = url.searchParams.get('snapshots');
          if (snapshotsId !== null) {
            const snapshots = store.treatment.snapshots(id, snapshotsId);
            if (!snapshots) throw new HttpError(404, 'Piano di cura non trovato.');
            json(response, 200, { snapshots });
            return;
          }
          const signatureId = url.searchParams.get('signature');
          if (signatureId !== null) {
            const signature = store.treatment.signature(id, signatureId);
            if (!signature) throw new HttpError(404, 'Firma del piano di cura non trovata.');
            json(response, 200, { signature });
            return;
          }
          const result = { plans: store.treatment.list(id) };
          // Stime per voce alla data indicata, per chi può consultare le Assicurazioni.
          const estimateDate = url.searchParams.get('estimates');
          if (estimateDate !== null && permissions.includes('insurance:read')) {
            result.estimates = applyInput(() => Object.fromEntries(result.plans.map(plan => [plan.id, store.insurance.planLineEstimates(id, {
              date: estimateDate, lines: plan.lines.map(line => ({ code: line.code, quantity: line.quantity, amountCents: line.totalCents })),
            })])));
          }
          if (url.searchParams.get('include') === 'catalog') {
            result.catalog = store.account.listProcedures({ pricing: { patientId: id } });
            result.feeSchedule = store.account.feeSchedules.applies(id, null);
            // Scelte per operatore, prognosi e diagnosi delle voci; le voci disattivate servono a mostrare i nomi già usati.
            const definitions = category => store.studio.definitions.list(category, { includeInactive: true })
              .map(({ id, name, active }) => ({ id, name, active: Boolean(active) }));
            result.lineOptions = {
              providers: store.availability.providers().map(({ id, name, active }) => ({ id, name, active: active !== 0 && active !== false })),
              prognoses: definitions('prognosis'), diagnoses: definitions('diagnosis'),
            };
            if (permissions.includes('patients:read')) result.patientFields = filledFields(store, id, 'treatment');
            if (permissions.includes('agenda:write') && permissions.includes('workflow:write')) {
              result.bookablePlanIds = store.workflow.bookablePlanIds(id, result.plans);
            }
            if (permissions.includes('insurance:read')) result.preauths = store.insurance.preauths.list(id);
            if (permissions.includes('clinical:read')) {
              // Piano attivo: anche le prestazioni da eseguire della Cartella non collegate a un piano.
              result.chartPlanned = store.clinical.get(id).procedures
                .filter(procedure => procedure.status === 'planned' && !procedure.voidedAt && !procedure.planId)
                .map(({ id: procedureId, code, label, tooth, surfaces, quantity, date }) => ({ id: procedureId, code, label, tooth, surfaces, quantity, date }));
              result.labCases = store.laboratory.list(id).filter(item => item.planId)
                .map(({ id: caseId, planId, lab, work, dueDate, status }) => ({ id: caseId, planId, lab, work, dueDate, status }));
            }
          }
          json(response, 200, result);
          return;
        }
        if (method === 'POST') {
          const body = await parseBody(request, 32_768);
          const plan = recorded(() => store.treatment.list(id), () => store.treatment.create(id, body));
          json(response, 201, { plan });
          return;
        }
        if (method === 'PATCH') {
          const body = await parseBody(request, 32_768);
          const actor = user?.name ?? 'Demo locale';
          if (body?.action === 'email') {
            // Invio del preventivo per e-mail (Email TP): il testo del piano nella coda dei messaggi del paziente.
            const plan = store.treatment.list(id).find(item => item.id === body.planId);
            if (!plan) throw new HttpError(404, 'Piano di cura non trovato.');
            if (plan.version !== body.version) throw new HttpError(409, 'Piano di cura aggiornato. Ricarica e riprova.');
            const patient = store.patientRegistry.get(id);
            const address = communications.patientAddress(patient, 'email');
            communications.requireSender('email');
            const target = patient.preferredLanguage || language;
            const studioName = store.studio.profile.get().name;
            const text = quoteText(plan, { patientName: patient.firstName + ' ' + patient.lastName, studioName, language: target });
            store.messages.send(id, {
              kind: 'reply', channel: 'email', address, text,
              subject: [translate(target, 'Preventivo') + ' · ' + plan.title, studioName].filter(Boolean).join(' · '),
            }, actor);
            response.auditTarget = plan.id;
            json(response, 200, { plans: store.treatment.list(id), queued: true });
            return;
          }
          const outcome = recorded(() => store.treatment.list(id), () => {
            if (body?.action === 'revise') return store.treatment.revise(id, body, actor);
            if (body?.action === 'decline') return store.treatment.decline(id, body, actor);
            if (body?.action === 'discount') return store.treatment.discount(id, body, actor);
            if (body?.action === 'update-fees') return store.treatment.updateFees(id, body, actor);
            if (body?.action === 'edit-line') return store.treatment.editLine(id, body, actor);
            if (body?.action === 'header') return store.treatment.header(id, body, actor);
            if (body?.action === 'snapshot') return store.treatment.saveSnapshot(id, body, actor);
            if (body?.action !== undefined && body?.action !== 'accept') throw new TypeError('Azione sul piano di cura non valida.');
            return store.treatment.accept(id, body, actor);
          });
          if (outcome === 'missing') throw new HttpError(404, 'Piano di cura non trovato.');
          if (outcome === 'alternative-accepted') throw new HttpError(409, 'È già stato accettato un piano di questo gruppo.');
          if (outcome === 'stale') throw new HttpError(409, 'Piano di cura aggiornato. Ricarica e riprova.');
          const result = { plans: store.treatment.list(id) };
          if (url.searchParams.get('include') === 'booking'
            && permissions.includes('agenda:write') && permissions.includes('workflow:write')) {
            result.bookablePlanIds = store.workflow.bookablePlanIds(id, result.plans);
          }
          json(response, 200, result);
          return;
        }
        throw new HttpError(405, 'Metodo non supportato.');
      }

      const treatmentTemplatesMatch = treatmentTemplatesPath.exec(url.pathname);
      if (treatmentTemplatesMatch) {
        const [, id] = treatmentTemplatesMatch;
        const templates = store.treatment.templates;
        if (method === 'POST' && !id) {
          const body = await parseBody(request, 32_768);
          response.auditTarget = recorded(() => templates.list(), () => templates.create(body));
        } else if (method === 'PATCH' && id) {
          const body = await parseBody(request, 32_768);
          const outcome = recorded(() => templates.list(), () => templates.update(id, body));
          if (outcome === 'missing') throw new HttpError(404, 'Modello non trovato.');
          if (outcome === 'stale') throw new HttpError(409, 'Il modello è cambiato. Aggiorna e riprova.');
        } else if (method !== 'GET' || id) {
          throw new HttpError(405, 'Metodo non supportato.');
        }
        json(response, method === 'POST' ? 201 : 200, { templates: templates.list() });
        return;
      }

      const consentsMatch = consentsPath.exec(url.pathname);
      if (consentsMatch) {
        const [, patientId] = consentsMatch;
        if (method !== 'GET' && method !== 'POST') throw new HttpError(405, 'Metodo non supportato.');
        const patient = store.patients.get(patientId);
        if (!patient) throw new HttpError(404, 'Paziente non trovato.');
        if (method === 'POST') {
          const body = await parseBody(request, 1024 * 1024);
          const patientName = patient.firstName + ' ' + patient.lastName;
          // Consenso dal piano di cura: il testo riporta le voci del piano proposto o accettato.
          let plan;
          if (body?.planId !== undefined) {
            if (!permissions.includes('treatment:read')) throw new HttpError(403, 'Permesso insufficiente.');
            const source = store.treatment.list(patientId).find(item => item.id === body.planId && item.status !== 'declined');
            if (!source) throw new HttpError(404, 'Piano di cura non trovato.');
            plan = { id: source.id, text: [translate('it-IT', 'Piano di cura «{0}», revisione {1}:', source.title, source.version),
              ...quoteLines(source)].join('\n') };
          }
          if (body?.action === 'preview') {
            json(response, 200, applyInput(() => store.documents.previewConsent(body, patientName, plan)));
            return;
          }
          recorded(() => store.documents.consents(patientId), () => store.documents.sign(patientId, body, {
            patientName, actor: user?.name ?? 'Demo locale', plan,
          }));
        }
        json(response, method === 'POST' ? 201 : 200, {
          templates: store.documents.templates(), letterTemplates: store.documents.configuredLetters(),
          consents: store.documents.consents(patientId),
        });
        return;
      }

      // Montaggi radiografici del paziente: elenco, creazione e collocazione delle immagini nelle caselle.
      const mountsMatch = mountsPath.exec(url.pathname);
      if (mountsMatch) {
        const [, patientId, mountId] = mountsMatch;
        if (!store.patients.get(patientId)) throw new HttpError(404, 'Paziente non trovato.');
        let status = 200;
        // Il nome del paziente, tra i valori delle caselle di testo, non entra nel registro.
        const auditMounts = () => store.mounts.list(patientId).map(({ fields, ...mount }) => mount);
        if (mountId && url.searchParams.get('include') === 'annotations') {
          const { getAnnotations, annotate } = store.mounts;
          if (!['GET', 'PATCH'].includes(method)) throw new HttpError(405, 'Metodo non supportato.');
          if (method === 'GET') return json(response, 200, applyInput(() => getAnnotations(patientId, mountId)));
          const body = await parseBody(request, maxDrawingBytes);
          return json(response, 200, recorded(() => auditDrawings(mountId, getAnnotations(patientId, mountId)), () => annotate(patientId, mountId, body)));
        }
        if (mountId && method === 'PATCH') {
          const body = await parseBody(request, 65_536);
          recorded(auditMounts, () => store.mounts.update(patientId, mountId, body));
        } else if (mountId && method === 'POST') {
          const body = await parseBody(request, maxUploadBytes);
          recorded(auditMounts, () => store.mounts.place(patientId, mountId, body));
          status = 201;
        } else if (mountId && method === 'DELETE') {
          recorded(auditMounts, () => store.mounts.remove(patientId, mountId, Number(url.searchParams.get('version') ?? NaN)));
        } else if (!mountId && method === 'POST') {
          const body = await parseBody(request);
          recorded(auditMounts, () => store.mounts.create(patientId, body));
          status = 201;
        } else if (method !== 'GET' || mountId) {
          throw new HttpError(405, 'Metodo non supportato.');
        }
        json(response, status, { mounts: store.mounts.list(patientId), layouts: store.mounts.layouts.list(), providers: store.mounts.providers() });
        return;
      }
      // Moduli standard dello studio: elenco e copia nella scheda.
      const formsMatch = documentFormsPath.exec(url.pathname);
      if (formsMatch) {
        const [, patientId] = formsMatch;
        if (!store.patients.get(patientId)) throw new HttpError(404, 'Paziente non trovato.');
        if (method === 'POST') {
          const { formId } = await parseBody(request);
          recorded(() => store.documents.list(patientId, { editable: true, includeArchived: true }), () => store.documentForms.insert(patientId, formId));
        } else if (method !== 'GET') throw new HttpError(405, 'Metodo non supportato.');
        json(response, method === 'POST' ? 201 : 200, { forms: store.documentForms.list({ activeOnly: true })
          .map(({ id, name, folder, sizeBytes }) => ({ id, name, folder, sizeBytes })) });
        return;
      }
      // Nota e firma, storico e spostamento di un documento; lo spostamento vale anche per un montaggio.
      const documentPartMatch = documentPartPath.exec(url.pathname);
      if (documentPartMatch) {
        const [, patientId, mount, documentId, part] = documentPartMatch;
        if (!store.patients.get(patientId)) throw new HttpError(404, 'Paziente non trovato.');
        if (part === 'move') {
          if (method !== 'POST') throw new HttpError(405, 'Metodo non supportato.');
          const body = await parseBody(request);
          const moved = applyInput(() => store.documentMoves[mount ? 'mount' : 'document'](patientId, documentId, body));
          // Lo spostamento compare nel registro di entrambe le schede.
          response.auditChanges = { record: [documentId, documentId], paziente: [patientId, moved.to], nome: [moved.name, moved.name],
            ...(mount && { immagini: [null, moved.ids.join(' ')] }) };
          audit({ actor: authenticated ? user?.sub ?? null : 'demo', operation: 'documents:write', targetId: moved.to, status: 200, changes: response.auditChanges });
          json(response, 200, { patientId: moved.to });
          return;
        }
        if (mount) throw new HttpError(404, 'Risorsa non trovata.');
        if (part === 'history') {
          if (method !== 'GET') throw new HttpError(405, 'Metodo non supportato.');
          if (!store.documents.getSignature(patientId, documentId)) throw new HttpError(404, 'Allegato non trovato.');
          const names = rows => Object.fromEntries(rows.map(row => [row.id, row.name]));
          json(response, 200, { events: store.audit.forRecord(patientId, documentId), names: { providerId: names(store.availability.providers()) } });
          return;
        }
        if (method === 'GET' && url.searchParams.get('image') === '1') {
          const image = store.documents.signatureImage(patientId, documentId);
          if (!image) throw new HttpError(404, 'Firma non trovata.');
          response.writeHead(200, { 'Content-Type': 'image/png', 'Content-Length': image.length });
          response.end(image);
          return;
        }
        const signatureRows = () => {
          const { note, signature } = store.documents.getSignature(patientId, documentId) ?? {};
          return [{ id: documentId, note, firmatario: signature?.signer, dataFirma: signature?.signedAt }];
        };
        if (method === 'PATCH') {
          const body = await parseBody(request, 1024 * 1024);
          if (!Number.isSafeInteger(body.version) || body.version < 1) throw new HttpError(400, 'Versione dell’allegato non valida.');
          const result = recorded(signatureRows, () => store.documents.setSignature(patientId, documentId, body, user?.name ?? 'Demo locale'));
          if (result === 'stale') throw new HttpError(409, 'L’allegato è cambiato. Aggiorna l’elenco e riprova.');
        } else if (method !== 'GET') throw new HttpError(405, 'Metodo non supportato.');
        const current = store.documents.getSignature(patientId, documentId);
        if (!current) throw new HttpError(404, 'Allegato non trovato.');
        json(response, 200, current);
        return;
      }
      const documentsMatch = documentsPath.exec(url.pathname);
      if (documentsMatch) {
        const [, patientId, documentId] = documentsMatch;
        const documentRows = () => store.documents.list(patientId, { editable: true, includeArchived: true });
        if (!store.patients.get(patientId)) throw new HttpError(404, 'Paziente non trovato.');
        if (documentId) {
          const part = url.searchParams.get('include');
          if (part === 'annotations' || part === 'view') {
            const [readPart, writePart] = part === 'view' ? [store.documents.getView, store.documents.adjust]
              : [store.documents.getAnnotations, store.documents.annotate];
            let result;
            if (method === 'GET') {
              result = readPart(patientId, documentId);
            } else if (method === 'PATCH') {
              const body = await parseBody(request, part === 'annotations' ? maxDrawingBytes : 32_768);
              if (!Number.isSafeInteger(body.version) || body.version < 1) throw new HttpError(400, 'Versione dell’allegato non valida.');
              result = recorded(() => part === 'annotations' ? auditDrawings(documentId, readPart(patientId, documentId))
                : [{ id: documentId, view: readPart(patientId, documentId).view }],
                () => writePart(patientId, documentId, body));
            } else {
              throw new HttpError(405, 'Metodo non supportato.');
            }
            const { status, ...payload } = result;
            if (status === 'missing') throw new HttpError(404, 'Allegato non trovato.');
            if (status === 'unsupported') throw new HttpError(415, 'Annotazioni e regolazioni sono disponibili solo per le immagini.');
            if (status === 'stale') throw new HttpError(409, 'L’immagine è cambiata. Ricaricala prima di salvare.');
            json(response, 200, payload);
            return;
          }
          if (method === 'PATCH') {
            const body = await parseBody(request);
            if (!Number.isSafeInteger(body.version) || body.version < 1) throw new HttpError(400, 'Versione dell’allegato non valida.');
            if (Object.hasOwn(body, 'appointmentId') && !permissions.includes('agenda:read')) {
              throw new HttpError(403, 'Operazione non consentita per il tuo ruolo.');
            }
            const result = recorded(documentRows, () => store.documents.edit(patientId, documentId, body));
            if (result === 'missing') throw new HttpError(404, 'Allegato non trovato.');
            if (result === 'stale') throw new HttpError(409, 'L’allegato è cambiato. Aggiorna l’elenco e riprova.');
            json(response, 200, {
              documents: store.documents.list(patientId, { editable: true, includeArchived: url.searchParams.get('archived') === '1' }),
            });
            return;
          }
          if (method !== 'GET') throw new HttpError(405, 'Metodo non supportato.');
          const preview = url.searchParams.get('preview') === '1';
          const document = store.documents.get(patientId, documentId, { preview });
          if (!document) throw new HttpError(404, 'Allegato non trovato.');
          if (preview && document.metadata.category !== 'image' && document.metadata.mimeType !== 'application/pdf') {
            throw new HttpError(415, 'Questo file si può solo scaricare.');
          }
          if (!preview && !permissions.includes('documents:export')) throw new HttpError(403, 'Permesso insufficiente.');
          writeDocument(response, document, preview);
          return;
        }
        if (method === 'POST') {
          const body = await parseBody(request, maxUploadBytes);
          recorded(documentRows, () => Object.hasOwn(body, 'files')
            ? store.documents.addBatch(patientId, body.files)
            : store.documents.add(patientId, body));
        } else if (method !== 'GET') {
          throw new HttpError(405, 'Metodo non supportato.');
        }
        json(response, method === 'POST' ? 201 : 200, {
          documents: store.documents.list(patientId, {
            editable: url.searchParams.get('include') === 'edit', includeArchived: url.searchParams.get('archived') === '1',
          }),
          ...(url.searchParams.get('include') === 'edit' && { providers: store.mounts.providers() }),
        });
        return;
      }

      if (url.pathname === '/api/recalls') {
        if (method !== 'GET') throw new HttpError(405, 'Metodo non supportato.');
        const { date: through } = requestDate(url.searchParams.get('through') ?? studioToday(timeZone));
        const recalls = applyInput(() => store.recalls.queue(through, {
          withDetails: url.searchParams.get('details') === '1', includeDeferred: url.searchParams.get('deferred') === '1',
          contact: url.searchParams.get('contact') ?? 'any', appointment: url.searchParams.get('appointment') ?? 'any',
        }));
        json(response, 200, { recalls, through });
        return;
      }

      if (url.pathname === '/api/insurance/carriers') {
        if (method !== 'GET') throw new HttpError(405, 'Metodo non supportato.');
        json(response, 200, { carriers: store.carriers.list() });
        return;
      }

      if (url.pathname === '/api/insurance/plans' || url.pathname === '/api/insurance/tariffs') {
        const catalog = store.insurance.plans;
        if (method === 'PUT') {
          const body = await parseBody(request);
          const outcome = recorded(() => [...catalog.list(), ...catalog.tariffs()], () => url.pathname.endsWith('/plans') ? catalog.savePlan(body) : catalog.saveTariff(body));
          if (outcome === 'stale') throw new HttpError(409, 'I dati assicurativi sono cambiati. Aggiorna l’elenco e riprova.');
          if (outcome === 'missing') throw new HttpError(404, 'Voce assicurativa non trovata.');
        } else if (method !== 'GET') {
          throw new HttpError(405, 'Metodo non supportato.');
        }
        json(response, 200, {
          plans: catalog.list(), tariffs: catalog.tariffs(), carriers: store.carriers.list(),
          procedures: store.account.listProcedures({ includeCategory: true }),
        });
        return;
      }

      if (url.pathname === '/api/recalls/campaign') {
        if (method !== 'GET' && method !== 'POST') throw new HttpError(405, 'Metodo non supportato.');
        const body = method === 'POST' ? await parseBody(request) : {
          through: url.searchParams.get('through'), channel: url.searchParams.get('channel') ?? 'sms',
          templateId: url.searchParams.get('templateId') || undefined };
        const today = studioToday(timeZone);
        // Modello scelto in Tabelle; senza modello resta il testo predefinito nella lingua del paziente.
        const template = body?.templateId ? store.messageTemplates.get(body.templateId) : null;
        if (body?.templateId && !template?.active) throw new HttpError(400, 'Scegli un modello di messaggio attivo.');
        const studioProfile = store.studio.profile.get();
        const plan = applyInput(() => planCampaign(store.recalls.queue(body?.through ?? '', { withDetails: true }),
          id => store.patientRegistry.get(id), {
            today, channel: body?.channel, live: availableChannels(gateways), normalizeAddress,
            isQueued: id => store.outbox.hasActive(id, 'recall'),
            message(patient, entry) {
              const target = patient.preferredLanguage || language;
              const due = new Intl.DateTimeFormat(target, { dateStyle: 'medium', timeZone: 'UTC' }).format(new Date(entry.dueDate + 'T00:00:00Z'));
              if (template) {
                return renderTemplate(template.body, { nome: patient.firstName, cognome: patient.lastName, richiamo: entry.title,
                  scadenza: due, studio: studioProfile.name, telefono_studio: studioProfile.phone });
              }
              return translate(target, 'Gentile {0}, le ricordiamo che è il momento del richiamo «{1}» (scadenza {2}). Ci contatti per fissare l’appuntamento.',
                patient.firstName, entry.title, due);
            },
          }));
        if (method === 'POST') {
          if (!plan.send.length) throw new HttpError(409, 'Nessun richiamo da inviare con questi criteri.');
          if (plan.send.length > 100) throw new HttpError(409, 'La campagna supera 100 messaggi: riduci la data limite.');
          const live = plan.send.filter(item => gateways[item.channel]);
          const simulated = plan.send.filter(item => !gateways[item.channel]);
          for (const channel of new Set(live.map(item => item.channel))) communications.requireSender(channel);
          // Canale senza gateway: nello storico con esito "simulato", tutti o nessuno; non conta come contatto.
          if (simulated.length) {
            store.recalls.addCommunications({
              entries: simulated.map(item => ({ patientId: item.patientId, recallId: item.recallId, channel: item.channel })),
              channel: 'sms',
              outcome: 'simulated', note: translate(language, 'Campagna automatica (invio simulato)'),
            }, { simulated: true });
          }
          // Canale con gateway: coda persistente; lo storico registra il contatto solo alla consegna.
          store.outbox.enqueueAll(live.map(item => ({
            patientId: item.patientId, kind: 'recall', channel: item.channel, address: item.address, body: item.message, recallId: item.recallId,
            subject: item.channel === 'email' ? [item.title, studioProfile.name].filter(Boolean).join(' · ') : '',
          })), user?.name ?? 'Demo locale');
          plan.queued = live.length;
          plan.simulated = simulated.length;
        }
        json(response, method === 'POST' ? 201 : 200, { ...plan, channels: availableChannels(gateways), templates: store.messageTemplates.list() });
        return;
      }

      if (url.pathname === '/api/recalls/communications') {
        if (method !== 'POST') throw new HttpError(405, 'Metodo non supportato.');
        const body = await parseBody(request, 32_768);
        const saved = applyInput(() => store.recalls.addCommunications(body));
        json(response, 201, { saved });
        return;
      }

      const recallMatch = recallPath.exec(url.pathname);
      if (recallMatch) {
        const [, patientId, recallId, communications] = recallMatch;
        const allowed = recallId ? ['PATCH'] : communications ? ['POST'] : ['GET', 'POST'];
        if (!allowed.includes(method)) throw new HttpError(405, 'Metodo non supportato.');
        if (!store.patients.get(patientId)) throw new HttpError(404, 'Paziente non trovato.');
        if (method === 'POST') {
          const body = await parseBody(request);
          applyInput(() => communications
            ? store.recalls.addCommunication(patientId, body)
            : store.recalls.addRecall(patientId, body));
        }
        if (method === 'PATCH') {
          const body = await parseBody(request);
          const outcome = applyInput(() => store.recalls.transitionRecall(patientId, recallId, body));
          if (outcome === 'missing') throw new HttpError(404, 'Richiamo non trovato.');
          if (outcome === 'stale') throw new HttpError(409, 'Richiamo già aggiornato. Ricarica e riprova.');
        }
        json(response, method === 'POST' ? 201 : 200, store.recalls.get(patientId));
        return;
      }

      if (url.pathname === '/api/insurance/claims') {
        if (method !== 'GET') throw new HttpError(405, 'Metodo non supportato.');
        json(response, 200, { claims: applyInput(() => store.insurance.worklist({
          status: url.searchParams.get('status') ?? 'open',
          followup: url.searchParams.get('followup') ?? 'any',
          minAgeDays: url.searchParams.get('minAgeDays') ?? '0',
          ...Object.fromEntries(['carrier', 'name', 'number', 'sentFrom', 'sentTo'].map(key => [key, url.searchParams.get(key) ?? ''])), checks: true,
        })) });
        return;
      }
      if (url.pathname === '/api/insurance/remittance') {
        if (method !== 'POST') throw new HttpError(405, 'Metodo non supportato.');
        if (!permissions.includes('account:write')) throw new HttpError(403, 'Operazione non consentita per il tuo ruolo.');
        const body = await parseBody(request, 65_536);
        try {
          const patientIds = [...new Set((Array.isArray(body?.payments) ? body.payments : [])
            .map(payment => payment?.patientId).filter(id => typeof id === 'string' && recordId.test(id)))];
          json(response, 201, recorded(() => patientIds.flatMap(id => store.insurance.listClaims(id)), () => store.insurance.remit(body, user?.name)));
        } catch (error) {
          if (error instanceof ClaimError) throw new HttpError(error.status, error.message);
          throw error;
        }
        return;
      }
      // Preautorizzazioni delle voci di un piano di cura (PreAuth del desktop).
      const preauthsMatch = preauthsPath.exec(url.pathname);
      if (preauthsMatch) {
        const [, patientId, preauthId] = preauthsMatch;
        if (preauthId ? method !== 'PATCH' : method !== 'GET' && method !== 'POST') throw new HttpError(405, 'Metodo non supportato.');
        if (!store.patients.get(patientId)) throw new HttpError(404, 'Paziente non trovato.');
        if (method !== 'GET') {
          const body = await parseBody(request);
          const preauths = store.insurance.preauths;
          let outcome;
          try {
            outcome = recorded(() => preauths.list(patientId), () => {
              if (preauthId) return preauths.change(patientId, preauthId, body);
              if (!permissions.includes('treatment:read')) throw new HttpError(403, 'Permesso insufficiente.');
              const plan = store.treatment.list(patientId).find(item => item.id === body?.planId);
              return preauths.create(patientId, { plan, positions: body?.positions, coverageId: body?.coverageId,
                date: body?.date }, user?.name ?? 'Demo locale');
            });
          } catch (error) {
            if (error instanceof ClaimError) throw new HttpError(error.status, error.message);
            throw error;
          }
          if (outcome === 'missing') throw new HttpError(404, 'Preautorizzazione non trovata.');
          if (outcome === 'stale') throw new HttpError(409, 'La preautorizzazione è cambiata. Aggiorna e riprova.');
        }
        json(response, method === 'POST' ? 201 : 200, { preauths: store.insurance.preauths.list(patientId) });
        return;
      }

      const claimsMatch = insuranceClaimsPath.exec(url.pathname);
      if (claimsMatch) {
        const [, patientId, claimId] = claimsMatch;
        if (claimId ? method !== 'PATCH' : method !== 'GET' && method !== 'POST') throw new HttpError(405, 'Metodo non supportato.');
        if (!store.patients.get(patientId)) throw new HttpError(404, 'Paziente non trovato.');
        if (method !== 'GET') {
          const body = await parseBody(request);
          try {
            recorded(() => store.insurance.listClaims(patientId), () => claimId
              ? (body?.action === 'resubmit' ? store.insurance.resubmitClaim(patientId, claimId, body, user?.name) : store.insurance.changeClaimStatus(patientId, claimId, body, user?.name))
              : store.insurance.createClaim(patientId, body));
          } catch (error) {
            if (error instanceof ClaimError) throw new HttpError(error.status, error.message);
            throw error;
          }
        }
        json(response, method === 'POST' ? 201 : 200, {
          claims: store.insurance.listClaims(patientId, { details: true }),
          ...(permissions.includes('account:read') && { charges: store.insurance.claimable(patientId) }),
        });
        return;
      }

      const insuranceMatch = insurancePath.exec(url.pathname);
      if (insuranceMatch) {
        const [, patientId, action] = insuranceMatch;
        const coverageId = action && action !== 'estimate' && action !== 'coordinated-estimate' ? action : null;
        if (coverageId ? method !== 'PATCH' : method !== 'POST' && (method !== 'GET' || action)) {
          throw new HttpError(405, 'Metodo non supportato.');
        }
        if (!store.patients.get(patientId)) throw new HttpError(404, 'Paziente non trovato.');
        if (method === 'GET' && url.searchParams.get('include') === 'appointment') {
          const { date } = requestDate(url.searchParams.get('date'));
          json(response, 200, { coverages: store.insurance.activeCoverages(patientId, date) });
          return;
        }
        if (method === 'GET' && url.searchParams.get('include') === 'verification') {
          const coverages = store.insurance.list(patientId, { editable: true }).map(
            ({ id, version, verifiedOn, verificationStatus, verificationNote }) => ({
              id, version, verifiedOn, verificationStatus, verificationNote, history: store.insurance.verificationHistory(id),
            }));
          json(response, 200, { coverages });
          return;
        }
        if (method === 'POST') {
          const body = await parseBody(request);
          if (action === 'coordinated-estimate') {
            const plan = store.treatment.list(patientId).find(plan => plan.id === body.planId);
            if (!plan) throw new HttpError(404, 'Piano di cura non trovato per questo paziente.');
            json(response, 200, applyInput(() => store.insurance.estimateCoordinated(patientId, {
              date: body.date, lines: plan.lines.map(line => ({ code: line.code, quantity: line.quantity, amountCents: line.totalCents })),
            })));
            return;
          }
          if (action === 'estimate') {
            const plan = store.treatment.list(patientId).find(plan => plan.id === body.planId);
            if (!plan) throw new HttpError(404, 'Piano di cura non trovato per questo paziente.');
            const totals = applyInput(() => store.insurance.estimate(patientId, {
              coverageId: body.coverageId, date: body.date, totalCents: plan.totalCents,
              lines: plan.lines.map(line => ({ code: line.code, quantity: line.quantity, amountCents: line.totalCents })),
            }));
            if (!totals) throw new HttpError(404, 'Copertura non trovata per questo paziente.');
            json(response, 200, totals);
            return;
          }
          recorded(() => store.insurance.list(patientId, { editable: true }), () => store.insurance.add(patientId, body));
        }
        if (method === 'PATCH') {
          const body = await parseBody(request);
          const result = recorded(() => store.insurance.list(patientId, { editable: true }), () => store.insurance.edit(patientId, coverageId, body));
          if (result === 'missing') throw new HttpError(404, 'Copertura non trovata per questo paziente.');
          if (result === 'stale') throw new HttpError(409, 'La copertura è cambiata. Aggiorna l’elenco e riprova.');
        }
        const plans = store.treatment.list(patientId).map(({ id, title, status, totalCents }) => ({
          id, title, status, totalCents,
        }));
        json(response, method === 'POST' ? 201 : 200, {
          coverages: store.insurance.list(patientId, { editable: url.searchParams.get('include') === 'edit' }), plans,
          ...(url.searchParams.get('include') === 'edit' && {
            procedures: store.account.listProcedures().map(({ code, label }) => ({ code, label })),
          }),
        });
        return;
      }

      // Report personalizzati: insiemi di dati e colonne da elenchi ammessi, ognuno con i permessi di lettura del proprio modulo.
      const builderMatch = /^\/api\/reports\/builder(?:\/(run(?:[.]csv)?)|\/([0-9a-f-]{36})(\/duplicate)?)?$/.exec(url.pathname);
      if (builderMatch) {
        const [, runPath, definitionId, duplicate] = builderMatch;
        const builder = store.reports.builder;
        const builderCall = operation => {
          try {
            return applyInput(operation);
          } catch (error) {
            if (error instanceof ReportBuilderError) throw new HttpError(error.status, error.message);
            throw error;
          }
        };
        if (runPath) {
          if (method !== 'POST') throw new HttpError(405, 'Metodo non supportato.');
          const body = await parseBody(request);
          const report = builderCall(() => builder.run(readDefinition(body?.definition, permissions)));
          if (runPath === 'run.csv') {
            response.writeHead(200, {
              'Content-Type': 'text/csv; charset=utf-8',
              'Content-Disposition': `attachment; filename="report-${report.dataset}.csv"`,
            });
            response.end(analyticsCsv(report, { spreadsheet: body?.format === 'spreadsheet', translate: text => translate(language, text) }));
          } else {
            json(response, 200, report);
          }
          return;
        }
        if (!definitionId) {
          if (method === 'GET') {
            json(response, 200, { datasets: builder.datasets(permissions), reports: builder.list(permissions, user), rowLimit: reportRowLimit });
            return;
          }
          if (method !== 'POST') throw new HttpError(405, 'Metodo non supportato.');
          const body = await parseBody(request);
          const saved = builderCall(() => builder.create(body, user, permissions));
          response.auditTarget = saved.id;
          response.auditChanges = fieldChanges({}, { name: saved.name, dataset: saved.dataset });
          json(response, 201, saved);
          return;
        }
        if (duplicate) {
          if (method !== 'POST') throw new HttpError(405, 'Metodo non supportato.');
          const copy = builderCall(() => builder.duplicate(definitionId, user, permissions));
          response.auditTarget = copy.id;
          response.auditChanges = fieldChanges({}, { name: copy.name, dataset: copy.dataset, duplicateOf: definitionId });
          json(response, 201, copy);
          return;
        }
        if (method === 'GET') {
          json(response, 200, builderCall(() => builder.get(definitionId, permissions)));
          return;
        }
        if (method === 'PUT') {
          const body = await parseBody(request);
          const { before, after } = builderCall(() => builder.update(definitionId, body, user, permissions));
          const summary = ({ name, dataset, definition }) => ({ name, dataset, definition: JSON.stringify(definition) });
          response.auditChanges = fieldChanges(summary(before), summary(after));
          json(response, 200, after);
          return;
        }
        if (method === 'DELETE') {
          const body = await parseBody(request);
          const removed = builderCall(() => builder.remove(definitionId, body, user, permissions));
          response.auditChanges = fieldChanges({ name: removed.name, dataset: removed.dataset }, {});
          json(response, 200, { deleted: removed.id });
          return;
        }
        throw new HttpError(405, 'Metodo non supportato.');
      }

      if (url.pathname === '/api/reports' || url.pathname === '/api/reports.csv') {
        if (method !== 'GET') throw new HttpError(405, 'Metodo non supportato.');
        const type = url.searchParams.get('type') ?? 'daily';
        if (type !== 'daily') {
          // Le pratiche in sospeso mostrano pazienti e compagnie: servono anche le letture di anagrafica e assicurazioni.
          if (['outstanding-claims', 'unclaimed-procedures'].includes(type) && !['patients:read', 'insurance:read'].every(name => permissions.includes(name))) {
            throw new HttpError(403, 'Operazione non consentita per il tuo ruolo.');
          }
          const report = applyInput(() => store.reports.run(type, type === 'aging'
            ? { asOf: url.searchParams.get('asOf') }
            : type === 'outstanding-claims' ? { status: url.searchParams.get('status') ?? 'sent',
              insurer: url.searchParams.get('insurer') ?? '', provider: url.searchParams.get('provider') ?? '' }
            : { from: url.searchParams.get('from'), to: url.searchParams.get('to'),
              procedure: url.searchParams.get('procedure') ?? '', provider: url.searchParams.get('provider') ?? '',
              includeProviders: url.searchParams.get('include') === 'providers',
              group: url.searchParams.get('group'), metrics: url.searchParams.getAll('metric') }));
          if (url.pathname === '/api/reports.csv') {
            response.writeHead(200, {
              'Content-Type': 'text/csv; charset=utf-8',
              'Content-Disposition': `attachment; filename="report-${type}.csv"`,
            });
            response.end(analyticsCsv(report, {
              spreadsheet: url.searchParams.get('format') === 'spreadsheet', translate: text => translate(language, text),
            }));
          } else {
            json(response, 200, report);
          }
          return;
        }
        const includeOutstanding = url.searchParams.get('include') === 'outstanding';
        const report = applyInput(() => store.reports.get({
          from: url.searchParams.get('from'), to: url.searchParams.get('to'),
        }, { includeOutstanding }));
        if (url.pathname === '/api/reports.csv') {
          response.writeHead(200, {
            'Content-Type': 'text/csv; charset=utf-8',
            'Content-Disposition': 'attachment; filename="report-operativo.csv"',
          });
          response.end(reportCsv(report.days, language, url.searchParams.get('format') === 'spreadsheet', includeOutstanding));
        } else {
          json(response, 200, report);
        }
        return;
      }

      const exchangeMatch = exchangePath.exec(url.pathname);
      if (exchangeMatch) {
        if (method !== 'GET') throw new HttpError(405, 'Metodo non supportato.');
        const [, patientId] = exchangeMatch;
        if (!store.patients.get(patientId)) throw new HttpError(404, 'Paziente non trovato.');
        const include = (url.searchParams.get('include') ?? '').split(',').filter(item => item === 'plans' || item === 'recalls');
        const version = Number(url.searchParams.get('version') ?? 1);
        if (version !== 1 && version !== 2) throw new HttpError(400, 'Versione del formato di scambio non supportata.');
        // Il file contiene appuntamenti e prestazioni, ed eventualmente piani e richiami: servono i rispettivi permessi di lettura.
        const needs = ['agenda:read', 'clinical:read',
          include.includes('plans') && 'treatment:read', include.includes('recalls') && 'recalls:read'].filter(Boolean);
        if (needs.some(permission => !permissions.includes(permission))) {
          throw new HttpError(403, 'Operazione non consentita per il tuo ruolo.');
        }
        const data = store.exchange.get(patientId, { include, version });
        response.setHeader('Content-Disposition', 'attachment; filename="opendental-web-v' + version + '.json"');
        json(response, 200, data);
        return;
      }

      const fhirMatch = fhirPath.exec(url.pathname);
      if (fhirMatch) {
        if (method !== 'GET') throw new HttpError(405, 'Metodo non supportato.');
        const [, patientId] = fhirMatch;
        const patient = store.patientRegistry.get(patientId);
        if (!patient) throw new HttpError(404, 'Paziente non trovato.');
        if (fhirMatch[2] === 'hl7') {
          response.writeHead(200, { 'Content-Type': 'application/hl7-v2; charset=utf-8',
            'Content-Disposition': 'attachment; filename="paziente-adt-a04.hl7"' });
          response.end(hl7Adt(patient));
          return;
        }
        const allergies = permissions.includes('clinical:read') ? store.clinical.get(patientId).profile.allergies : '';
        response.setHeader('Content-Disposition', 'attachment; filename="paziente-fhir-r4.json"');
        // Appuntamenti e prestazioni entrano nel bundle solo se il ruolo può leggerli, come le allergie.
        const exchange = store.exchange.get(patientId);
        if (!permissions.includes('agenda:read')) exchange.appointments = [];
        if (!permissions.includes('clinical:read')) exchange.procedures = [];
        json(response, 200, fhirBundle({ patient, exchange, allergies }));
        return;
      }

      const patientImportMatch = patientImportPath.exec(url.pathname);
      if (patientImportMatch) {
        if (method !== 'POST') throw new HttpError(405, 'Metodo non supportato.');
        const apply = patientImportMatch[1] === 'import';
        if (apply && !permissions.includes('patients:write')) throw new HttpError(403, 'Operazione non consentita per il tuo ruolo.');
        const body = await parseBody(request, 600 * 1024);
        const rows = applyInput(() => {
          if (typeof body?.fhir === 'string') {
            let parsed;
            try { parsed = JSON.parse(body.fhir); } catch { throw new TypeError('Il file FHIR non è un JSON valido.'); }
            return patientsFromFhir(parsed);
          }
          if (typeof body?.hl7 === 'string') return patientsFromHl7(body.hl7);
          return parseCsv(body?.csv);
        });
        const result = store.patientRegistry.importPatients(rows, { apply, actor: user });
        json(response, apply ? 201 : 200, result);
        return;
      }

      const importMatch = exchangeImportPath.exec(url.pathname);
      if (importMatch) {
        if (method !== 'POST') throw new HttpError(405, 'Metodo non supportato.');
        const [, patientId, action] = importMatch;
        const patient = store.patients.get(patientId);
        if (!patient) throw new HttpError(404, 'Paziente non trovato.');
        const data = await parseBody(request, 512 * 1024);
        const options = {
          operatoryIds, operatoryLabels: agendaOperatories(language),
          allowSchedulingMapping: permissions.includes('exchange:write') && permissions.includes('agenda:write'),
          canImportRecalls: permissions.includes('exchange:write') && permissions.includes('recalls:write'),
          recallTitle: translate(language, 'Richiamo importato'),
          findProcedure: code => store.account.listProcedures({ includeInactive: true }).find(item => item.code === code),
        };
        try {
          if (action === 'preview') {
            json(response, 200, store.exchange.preview(patientId, data, options));
            return;
          }
          const needs = [
            Array.isArray(data?.appointments) && data.appointments.length > 0 && 'agenda:write',
            Array.isArray(data?.appointments) && data.appointments.length > 0 && 'agenda:create',
            Array.isArray(data?.procedures) && data.procedures.length > 0 && 'clinical:write',
            data?.version === 2 && data.importOptions?.includeRecalls === true && 'recalls:write',
          ].filter(Boolean);
          if (needs.some(permission => !permissions.includes(permission))) {
            throw new HttpError(403, 'Operazione non consentita per il tuo ruolo.');
          }
          const summary = store.exchange.apply(patientId, data, { ...options, patientName: patient.firstName + ' ' + patient.lastName });
          json(response, 201, { imported: summary });
        } catch (error) {
          if (error instanceof ExchangeError) {
            throw new HttpError(error.status ?? (action === 'import' && error.errors.length ? 409 : 400), error.message, { errors: error.errors });
          }
          throw error;
        }
        return;
      }

      // Interfaccia HL7: stato della coda, registro dei messaggi, reinvio e consegna immediata.
      if (url.pathname === '/api/exchange/hl7') {
        if (method !== 'GET') throw new HttpError(405, 'Metodo non supportato.');
        const params = url.searchParams;
        const direction = params.get('direction') || null;
        const state = params.get('state') || null;
        const patientId = params.get('patientId') || null;
        const page = Number(params.get('page') ?? 1);
        if ((direction && !['in', 'out'].includes(direction)) || (state && !hl7States.includes(state))
          || (patientId && !recordId.test(patientId)) || !Number.isSafeInteger(page) || page < 1 || page > 1000) {
          throw new HttpError(400, 'Filtri del registro HL7 non validi.');
        }
        const { outbound, inbound } = store.hl7.configuration();
        json(response, 200, {
          configuration: {
            outbound: outbound ? outbound.host + ':' + outbound.port : null,
            inbound: inbound ? inbound.host + ':' + inbound.port : null,
            delivery: Boolean(hl7Sender),
          },
          counts: store.hl7.counts(), ...store.hl7.list({ direction, state, patientId, page }),
        });
        return;
      }
      if (url.pathname === '/api/exchange/hl7/deliver') {
        if (method !== 'POST') throw new HttpError(405, 'Metodo non supportato.');
        if (!hl7Sender) throw new HttpError(409, 'L’interfaccia HL7 in uscita non è configurata.');
        json(response, 200, { delivery: await deliverHl7({ force: true }), counts: store.hl7.counts() });
        return;
      }
      const hl7Match = hl7MessagePath.exec(url.pathname);
      if (hl7Match) {
        const [, messageId, resend] = hl7Match;
        if (resend) {
          if (method !== 'POST') throw new HttpError(405, 'Metodo non supportato.');
          const created = store.hl7.resend(messageId);
          response.auditTarget = created;
          json(response, 201, { message: store.hl7.get(created) });
          return;
        }
        if (method !== 'GET') throw new HttpError(405, 'Metodo non supportato.');
        json(response, 200, { message: store.hl7.get(messageId) });
        return;
      }

      if (url.pathname === '/api/exchange/patients.csv') {
        if (method !== 'GET') throw new HttpError(405, 'Metodo non supportato.');
        response.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="anagrafiche.csv"' });
        response.end(patientsCsv(store.patientRegistry.exportActive()));
        return;
      }

      if (/^\/api\/exchange\/agenda[.](?:csv|ics|hl7)$/.test(url.pathname)) {
        if (method !== 'GET') throw new HttpError(405, 'Metodo non supportato.');
        const from = url.searchParams.get('from') ?? '';
        const to = url.searchParams.get('to') ?? '';
        const start = Date.parse(from + 'T00:00:00.000Z');
        const end = Date.parse(to + 'T00:00:00.000Z');
        if (!/^\d{4}-\d\d-\d\d$/.test(from) || !/^\d{4}-\d\d-\d\d$/.test(to) || !Number.isFinite(start) || !Number.isFinite(end)
          || new Date(start).toISOString().slice(0, 10) !== from || new Date(end).toISOString().slice(0, 10) !== to
          || end < start || end - start > 30 * 86_400_000) {
          throw new HttpError(400, 'Scegli un intervallo valido da 1 a 31 giorni.');
        }
        const rows = store.exchange.agenda(dayRange(from, timeZone).start, dayRange(to, timeZone).end);
        if (url.pathname.endsWith('.hl7')) {
          response.writeHead(200, {
            'Content-Type': 'application/hl7-v2; charset=utf-8',
            'Content-Disposition': `attachment; filename="agenda-${from}-${to}.hl7"`,
          });
          response.end(hl7Siu(rows));
          return;
        }
        if (url.pathname.endsWith('.ics')) {
          response.writeHead(200, {
            'Content-Type': 'text/calendar; charset=utf-8',
            'Content-Disposition': `attachment; filename="agenda-${from}-${to}.ics"`,
          });
          response.end(icalendar(rows, { title: translate(language, 'Appuntamento') }));
          return;
        }
        const lines = ['id,beginsAt,durationMinutes,operatoryId,status,patientId',
          ...rows.map(row => [row.id, row.beginsAt, row.durationMinutes, row.operatoryId, row.status, row.patientId ?? ''].join(','))];
        response.writeHead(200, {
          'Content-Type': 'text/csv; charset=utf-8',
          'Content-Disposition': `attachment; filename="agenda-${from}-${to}.csv"`,
        });
        response.end(lines.join('\r\n') + '\r\n');
        return;
      }

      const patientMatch = patientPath.exec(url.pathname);
      if (patientMatch && (method === 'GET' || method === 'PATCH')) {
        const [, id] = patientMatch;
        if (method === 'PATCH') {
          const body = await parseBody(request);
          const before = store.patientRegistry.get(id);
          if (before) requireFilled(store, body, before);
          const patient = applyInput(() => store.patientRegistry.update(id, registrationVersion(body.version), body, user));
          response.auditChanges = fieldChanges(before, patient);
          json(response, 200, { patient });
          return;
        }
        const extended = url.searchParams.get('include') === 'registration';
        const patient = extended ? store.patientRegistry.get(id) : store.patients.get(id);
        if (!patient) throw new HttpError(404, 'Paziente non trovato.');
        const today = studioToday(timeZone);
        json(response, 200, {
          patient, appointments: permissions.includes('agenda:read') ? store.listByPatient(id) : [],
          ...(extended && { relationships: store.patientRelationships.list(id), household: store.patientHouseholds.get(id),
            guardians: store.patientRelationships.guardiansOf(id),
            superFamily: superFamilyView(store, store.patientHouseholds.superFamily(id)), clones: store.patientClones.list(id),
            fields: store.patientFields.forPatient(id, { location: 'patient' }),
            ...(patient.duplicateOf && { primaryPatient: store.patients.get(patient.duplicateOf) }),
          }),
          ...(extended && permissions.includes('patients:write') && { changes: store.patientRegistry.history(id) }),
          ...(extended && permissions.includes('recalls:read') && { nextRecall: store.recalls.nextPending(id) }),
          ...(extended && permissions.includes('recalls:read') && { recalls: store.recallGrid(id) }),
          ...(extended && { summaryFields: store.patientTools.summary().fields, discountPlan: store.discountPlans.current(id) }),
          ...(extended && permissions.includes('insurance:read') && {
            activeInsurance: store.insurance.list(id).filter(item =>
              item.validFrom <= today && (item.validTo === null || item.validTo >= today)).length,
          }),
          ...(extended && permissions.includes('account:read') && { balanceCents: store.account.get(id).balanceCents }),
        });
        return;
      }

      const patientPhotoMatch = patientPhotoPath.exec(url.pathname);
      if (patientPhotoMatch) {
        const [, id] = patientPhotoMatch;
        if (!store.patients.get(id)) throw new HttpError(404, 'Paziente non trovato.');
        if (method === 'GET') {
          const photo = store.patientRegistry.photo(id);
          if (!photo) throw new HttpError(404, 'Foto del paziente non trovata.');
          response.writeHead(200, {
            'Content-Type': photo.mimeType, 'Content-Length': photo.content.length,
            'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
          });
          response.end(photo.content);
          return;
        }
        if (method === 'PUT' || method === 'POST') {
          const body = await parseBody(request, 2 * 1024 * 1024);
          const before = store.patientRegistry.get(id);
          const patient = applyInput(() => store.patientRegistry.savePhoto(id, registrationVersion(body.version), body, user));
          response.auditChanges = { photo: [before?.hasPhoto ?? false, patient.hasPhoto] };
          json(response, 200, { patient });
          return;
        }
        if (method === 'DELETE') {
          const body = await parseBody(request);
          const before = store.patientRegistry.get(id);
          const patient = applyInput(() => store.patientRegistry.removePhoto(id, registrationVersion(body.version), user));
          if (before?.hasPhoto || patient.hasPhoto) response.auditChanges = { photo: [before?.hasPhoto ?? false, patient.hasPhoto] };
          json(response, 200, { patient });
          return;
        }
        throw new HttpError(405, 'Metodo non supportato.');
      }

      const lettersMatch = lettersPath.exec(url.pathname);
      if (lettersMatch) {
        const [, id] = lettersMatch;
        const patient = store.patientRegistry.get(id);
        if (!patient) throw new HttpError(404, 'Paziente non trovato.');
        if (method !== 'GET' && method !== 'POST') throw new HttpError(405, 'Metodo non supportato.');
        const input = method === 'POST' ? await parseBody(request) : Object.fromEntries(url.searchParams);
        const today = studioToday(timeZone);
        const custom = store.documents.settings.find(input?.template, 'letter');
        const letter = applyInput(() => renderLetter(input?.template, {
          patient, date: today, recipient: input?.recipient, note: input?.note, author: user?.name ?? 'Demo locale',
          ...letterClinic(store.studio.profile.get()), custom }));
        if (method === 'GET') {
          json(response, 200, letter);
          return;
        }
        if (custom && custom.version !== input.version) throw new HttpError(409, 'Il modello è cambiato. Aggiorna l’anteprima e riprova.');
        const pdf = textPdf(letter.title, letter.paragraphs);
        applyInput(() => store.documents.add(id, {
          name: letter.title.replace(/[^\p{L}\p{N} -]/gu, '') + ' ' + today + '.pdf', category: 'document', mimeType: 'application/pdf',
          contentBase64: pdf.toString('base64'), folder: letter.folder, description: input?.recipient ? 'Destinatario: ' + String(input.recipient).trim().slice(0, 120) : '',
        }));
        json(response, 201, { documents: store.documents.list(id, { editable: true }) });
        return;
      }

      const referralMatch = patientReferralPath.exec(url.pathname);
      if (referralMatch) {
        const [, id, referralId, slip] = referralMatch;
        if (!store.patients.get(id)) throw new HttpError(404, 'Paziente non trovato.');
        if (slip) {
          if (method !== 'GET') throw new HttpError(405, 'Metodo non supportato.');
          const data = store.referrals.slip(id, referralId);
          const profile = store.studio.profile.get();
          json(response, 200, { ...data, patient: store.patientRegistry.get(id), studio: {
            name: profile.name ?? '', ...letterClinic(profile) }, date: studioToday(timeZone) });
          return;
        }
        const read = () => store.referrals.list(id);
        if (method === 'POST' && !referralId) {
          const body = await parseBody(request);
          recorded(read, () => store.referrals.add(id, body));
        } else if (method === 'PATCH' && referralId) {
          const body = await parseBody(request);
          recorded(read, () => store.referrals.update(id, referralId, body));
        } else if (method === 'DELETE' && referralId) {
          const body = await parseBody(request);
          recorded(read, () => store.referrals.remove(id, referralId, body?.version));
        } else if (method !== 'GET' || referralId) {
          throw new HttpError(405, 'Metodo non supportato.');
        }
        json(response, method === 'POST' ? 201 : 200, { referrals: read() });
        return;
      }

      const discountMatch = patientDiscountPath.exec(url.pathname);
      if (discountMatch) {
        const [, id, assignmentId] = discountMatch;
        if (!store.patients.get(id)) throw new HttpError(404, 'Paziente non trovato.');
        const read = () => store.discountPlans.list(id);
        if (method === 'POST' && !assignmentId) {
          const body = await parseBody(request);
          recorded(read, () => store.discountPlans.assign(id, body));
        } else if (method === 'DELETE' && assignmentId) {
          const body = await parseBody(request);
          recorded(read, () => store.discountPlans.remove(id, assignmentId, body?.version));
        } else if (method !== 'GET' || assignmentId) {
          throw new HttpError(405, 'Metodo non supportato.');
        }
        json(response, method === 'POST' ? 201 : 200, { assignments: read() });
        return;
      }

      // Eliminazione della scheda (F01): GET elenca i dati che la impediscono, DELETE la esegue se non ce ne sono.
      const deletionMatch = patientDeletionPath.exec(url.pathname);
      if (deletionMatch) {
        const [, id] = deletionMatch;
        const patient = store.patientRegistry.get(id);
        if (!patient) throw new HttpError(404, 'Paziente non trovato.');
        if (method === 'GET') {
          const blockers = store.patientTools.blockers(id);
          json(response, 200, { blockers, canDelete: blockers.length === 0 });
          return;
        }
        if (method !== 'DELETE') throw new HttpError(405, 'Metodo non supportato.');
        const body = await parseBody(request);
        const removed = store.patientTools.remove(id, registrationVersion(body.version));
        response.auditChanges = { patient: [removed.firstName + ' ' + removed.lastName, null] };
        json(response, 200, { removed: true });
        return;
      }

      const alertsMatch = patientAlertsPath.exec(url.pathname);
      if (alertsMatch) {
        const [, id, alertId] = alertsMatch;
        if (!store.patients.get(id)) throw new HttpError(404, 'Paziente non trovato.');
        if (method === 'POST' && !alertId) {
          const body = await parseBody(request);
          recorded(() => store.patientAlerts.list(id), () => store.patientAlerts.add(id, body, user?.name ?? 'Demo locale'));
        } else if (method === 'PATCH' && alertId) {
          const body = await parseBody(request);
          const outcome = recorded(() => store.patientAlerts.list(id), () => store.patientAlerts.archive(id, alertId, body?.version));
          if (outcome === 'missing') throw new HttpError(404, 'Avviso non trovato.');
          if (outcome === 'stale') throw new HttpError(409, 'L’avviso è cambiato. Aggiorna e riprova.');
        } else if (method !== 'GET' || alertId) {
          throw new HttpError(405, 'Metodo non supportato.');
        }
        json(response, method === 'POST' ? 201 : 200, { alerts: store.patientAlerts.list(id) });
        return;
      }

      const patientStatusMatch = patientStatusPath.exec(url.pathname);
      if (patientStatusMatch && method === 'PATCH') {
        const body = await parseBody(request);
        let status;
        if (Object.hasOwn(body, 'status')) {
          if (!['active', 'inactive', 'archived'].includes(body.status)) throw new HttpError(400, 'Stato paziente non valido.');
          status = body.status;
        } else if (typeof body.archived === 'boolean') {
          status = body.archived ? 'archived' : 'active';
        } else if (typeof body.inactive === 'boolean') {
          status = body.inactive ? 'inactive' : 'active';
        } else {
          throw new HttpError(400, 'Stato paziente non valido.');
        }
        const patient = store.patientRegistry.setStatus(patientStatusMatch[1], registrationVersion(body.version), status, user);
        json(response, 200, { patient });
        return;
      }

      const relationshipMatch = patientRelationshipPath.exec(url.pathname);
      if (relationshipMatch) {
        const [, patientId, id] = relationshipMatch;
        if (!id && method === 'POST') {
          const relationship = store.patientRelationships.add(patientId, await parseBody(request), user);
          json(response, 201, { relationship });
          return;
        }
        if (id && ['PATCH', 'DELETE'].includes(method)) {
          const body = await parseBody(request);
          const version = registrationVersion(body.version);
          if (method === 'DELETE') {
            store.patientRelationships.remove(patientId, id, version, user);
            json(response, 200, { removed: true });
          } else {
            const relationship = store.patientRelationships.update(patientId, id, version, body, user);
            json(response, 200, { relationship });
          }
          return;
        }
        throw new HttpError(405, 'Metodo non supportato.');
      }

      const duplicateMatch = patientDuplicatesPath.exec(url.pathname);
      if (duplicateMatch) {
        const [, id] = duplicateMatch;
        if (method === 'GET') {
          json(response, 200, { duplicates: store.patientRegistry.duplicateCandidates(id) });
          return;
        }
        if (method === 'PATCH') {
          const { primaryId, version } = await parseBody(request);
          if (typeof primaryId !== 'string' || !recordId.test(primaryId)) throw new HttpError(400, 'Seleziona un altro paziente.');
          const patient = store.patientRegistry.linkDuplicate(id, registrationVersion(version), primaryId, user);
          json(response, 200, { patient });
          return;
        }
        throw new HttpError(405, 'Metodo non supportato.');
      }

      // Unione di una scheda duplicata: anteprima (GET ?into=) e conferma (POST) con le versioni delle due schede.
      const mergeMatch = patientMergePath.exec(url.pathname);
      if (mergeMatch) {
        const [, id] = mergeMatch;
        if (method === 'GET') {
          const into = url.searchParams.get('into') ?? '';
          if (!recordId.test(into)) throw new HttpError(400, 'Seleziona la scheda di destinazione.');
          json(response, 200, store.patientMerge.preview(id, into));
          return;
        }
        if (method === 'POST') {
          const { targetId, version, targetVersion } = await parseBody(request);
          if (typeof targetId !== 'string' || !recordId.test(targetId)) throw new HttpError(400, 'Seleziona la scheda di destinazione.');
          const result = store.patientMerge.merge(id, registrationVersion(version), targetId, registrationVersion(targetVersion), user);
          response.auditChanges = { mergedInto: [null, targetId],
            ...Object.fromEntries(Object.entries(result.moved).map(([table, total]) => [table, [total, 0]])) };
          json(response, 200, result);
          return;
        }
        throw new HttpError(405, 'Metodo non supportato.');
      }

      // Strumenti del nucleo: aggiungi familiari, «Uguale per tutta la famiglia», tutori predefiniti.
      const householdToolMatch = patientHouseholdToolPath.exec(url.pathname);
      if (householdToolMatch) {
        const [, id, tool] = householdToolMatch;
        if (method !== 'POST') throw new HttpError(405, 'Metodo non supportato.');
        const body = await parseBody(request);
        const before = store.patientHouseholds.get(id);
        const version = before ? registrationVersion(body.version) : null;
        const households = store.patientHouseholds;
        const result = applyInput(() => tool === 'members' ? { household: households.addMembers(id, { ...body, version }, user) }
          : tool === 'share' ? households.share(id, { ...body, version }, user)
            : households.setDefaultGuardians(id, { version }, user));
        const ids = value => value?.members.map(member => member.id).sort().join(',') ?? '';
        response.auditChanges = tool === 'members' ? { members: [ids(before), ids(result.household)] }
          : tool === 'share' ? { shared: [null, (body.groups ?? []).join(',')], updated: [null, result.updated.length] }
            : { guardians: [null, result.added] };
        json(response, tool === 'members' ? 201 : 200, result);
        return;
      }

      // Campi aggiuntivi della scheda: lettura (anche per luogo) e salvataggio dei valori.
      const patientFieldsMatch = patientFieldsPath.exec(url.pathname);
      if (patientFieldsMatch) {
        const [, id] = patientFieldsMatch;
        if (method === 'GET') {
          const location = url.searchParams.get('location');
          if (location !== null && !patientFieldLocations.includes(location)) throw new HttpError(400, 'Luogo dei campi non valido.');
          json(response, 200, { fields: applyInput(() => store.patientFields.forPatient(id, location ? { location } : {})) });
          return;
        }
        if (method !== 'PUT') throw new HttpError(405, 'Metodo non supportato.');
        const body = await parseBody(request);
        const result = applyInput(() => store.patientFields.save(id, body, user));
        response.auditChanges = { patientFields: [null, result.changed.join(', ') || null] };
        json(response, 200, result);
        return;
      }

      // Cloni: elenco, creazione (POST), sincronizzazione (POST …/sync), interruzione (DELETE, del clone indicato o della scheda stessa).
      const clonesMatch = patientClonesPath.exec(url.pathname);
      if (clonesMatch) {
        const [, id, sub] = clonesMatch;
        const clones = store.patientClones;
        if (method === 'GET' && !sub) {
          json(response, 200, applyInput(() => clones.list(id)));
          return;
        }
        if (method === 'POST' && !sub) {
          const body = await parseBody(request);
          const result = applyInput(() => clones.create(id, body, user));
          response.auditChanges = { clone: [null, result.clone.id], primaryProviderId: [null, result.clone.primaryProviderId || null] };
          json(response, 201, result);
          return;
        }
        if (method === 'POST' && sub === 'sync') {
          const result = applyInput(() => clones.sync(id, user));
          response.auditChanges = { synced: [null, result.updated.length] };
          json(response, 200, result);
          return;
        }
        if (method === 'DELETE' && sub !== 'sync') {
          const result = applyInput(() => clones.break(id, sub ?? null, user));
          response.auditChanges = { clone: [sub ?? id, null] };
          json(response, 200, result);
          return;
        }
        throw new HttpError(405, 'Metodo non supportato.');
      }

      // Super famiglia: nuclei collegati, inclusione nell'estratto conto e saldi per nucleo.
      const superFamilyMatch = patientSuperFamilyPath.exec(url.pathname);
      if (superFamilyMatch) {
        const [, id] = superFamilyMatch;
        if (!store.patients.get(id)) throw new HttpError(404, 'Paziente non trovato.');
        const view = group => superFamilyView(store, group);
        if (method === 'GET') {
          json(response, 200, { superFamily: view(store.patientHouseholds.superFamily(id)) });
          return;
        }
        if (method !== 'PATCH') throw new HttpError(405, 'Metodo non supportato.');
        const { action, version, targetId = null, billing } = await parseBody(request);
        if (!['add', 'remove', 'billing', 'head', 'disband'].includes(action)
          || (targetId !== null && (typeof targetId !== 'string' || !recordId.test(targetId)))) {
          throw new HttpError(400, 'Scegli un’azione valida per la super famiglia.');
        }
        const before = store.patientHouseholds.superFamily(id);
        const summary = group => group ? { superFamily: group.id, head: group.headHouseholdId,
          households: group.families.map(family => family.householdId + (family.billing ? ':estratto' : '')).sort().join(',') } : {};
        const group = store.patientHouseholds.changeSuperFamily(id, {
          action, version: before ? registrationVersion(version) : null, targetId, billing,
        }, user);
        response.auditChanges = fieldChanges(summary(before), summary(group));
        json(response, 200, { superFamily: view(group) });
        return;
      }

      const householdMatch = patientHouseholdPath.exec(url.pathname);
      if (householdMatch) {
        const [, id] = householdMatch;
        if (method === 'POST') {
          json(response, 201, { household: store.patientHouseholds.create(id, user) });
          return;
        }
        if (method === 'PATCH') {
          const { action, version, memberId, validFrom, note, targetId = null, position } = await parseBody(request);
          if (!['add', 'contact', 'remove', 'guarantor', 'move', 'position'].includes(action) || typeof memberId !== 'string' || !recordId.test(memberId)
            || (targetId !== null && (typeof targetId !== 'string' || !recordId.test(targetId)))) {
            throw new HttpError(400, 'Scegli un’azione e un membro del nucleo validi.');
          }
          // Audit: referente, garante e membri prima e dopo la modifica.
          const summary = value => value && { household: value.id, contact: value.contactId, guarantor: value.guarantor?.id ?? null,
            guarantorFrom: value.guarantor?.validFrom ?? null, scheduledGuarantor: value.scheduledGuarantor?.id ?? null,
            scheduledFrom: value.scheduledGuarantor?.validFrom ?? null, members: value.members.map(member => member.id).sort().join(','),
            positions: value.members.filter(member => member.position).map(member => member.id + ':' + member.position).sort().join(',') };
          const before = store.patientHouseholds.get(id);
          const household = store.patientHouseholds.change(id, {
            action, memberId, version: registrationVersion(version), validFrom, note, targetId, position,
          }, user);
          response.auditChanges = fieldChanges(summary(before) ?? {}, summary(household) ?? {});
          json(response, 200, { household });
          return;
        }
        throw new HttpError(405, 'Metodo non supportato.');
      }

      if (url.pathname === '/api/agenda/conflicts') {
        if (method !== 'GET') throw new HttpError(405, 'Metodo non supportato.');
        const from = agendaDay(url.searchParams.get('from'), timeZone);
        const to = agendaDay(url.searchParams.get('to') ?? addDays(from.date, 30), timeZone);
        if (to.date < from.date || to.date > addDays(from.date, 91)) {
          throw new HttpError(400, 'Scegli un intervallo valido da 1 a 92 giorni.');
        }
        const chairNames = new Map([
          ...store.studio.operatories.list({ includeInactive: true }), ...agendaOperatories(),
        ].map(({ id, name }) => [id, name || id]));
        const providerNames = new Map(store.availability.providers().map(({ id, name }) => [id, name]));
        const appointments = store.conflicts.list({ start: from.start, end: to.end }).map(booking => ({
          ...booking, operatoryName: chairNames.get(booking.operatoryId) ?? booking.operatoryId,
          providerName: providerNames.get(booking.providerId) ?? null,
        }));
        json(response, 200, { from: from.date, to: to.date, timeZone, appointments });
        return;
      }

      if (url.pathname === '/api/agenda/confirmations' && method === 'GET') {
        const from = agendaDay(url.searchParams.get('from'), timeZone);
        const to = agendaDay(url.searchParams.get('to'), timeZone);
        const status = url.searchParams.get('status');
        const operatoryId = url.searchParams.get('operatoryId');
        // Giorni di calendario, non minuti: un giorno con il cambio d'ora dura 23 o 25 ore.
        if (to.date < from.date || to.date > addDays(from.date, 30)) {
          throw new HttpError(400, 'Scegli un intervallo valido da 1 a 31 giorni.');
        }
        if (status !== null && !store.confirmations.isStatus(status, { includeInactive: true })) {
          throw new HttpError(400, 'Stato di conferma non valido.');
        }
        if (operatoryId !== null && !operatoryIds.includes(operatoryId)) {
          throw new HttpError(400, 'Poltrona non valida.');
        }
        const smsState = url.searchParams.get('sms');
        if (smsState !== null && !['off', 'pending', 'sending', 'sent', 'confirmed', 'failed', 'expired', 'suppressed'].includes(smsState)) {
          throw new HttpError(400, 'Stato SMS non valido.');
        }
        let appointments = store.confirmations.list(from.start, to.end, { status, operatoryId });
        if (smsState !== null || url.searchParams.get('include') === 'sms') {
          appointments = appointments.map(appointment => ({ ...appointment, smsState: store.reminders.status(appointment.id).state }));
          if (smsState !== null) appointments = appointments.filter(appointment => appointment.smsState === smsState);
        }
        json(response, 200, { appointments, operatories: agendaOperatories(language) });
        return;
      }

      const confirmationMatch = appointmentConfirmationPath.exec(url.pathname);
      if (confirmationMatch && (method === 'GET' || method === 'PATCH')) {
        const [, id] = confirmationMatch;
        if (method === 'GET') {
          json(response, 200, saved(store.confirmations.detail(id)));
          return;
        }
        const body = await parseBody(request);
        if (!store.confirmations.isStatus(body.status)) throw new HttpError(400, 'Stato di conferma non valido.');
        const before = store.confirmations.statusOf(id);
        const outcome = saved(store.confirmations.update(id, versionFrom(body), body.status, user));
        response.auditChanges = fieldChanges({ confirmation: before }, { confirmation: body.status });
        json(response, 200, outcome);
        return;
      }

      const reminderMatch = appointmentReminderPath.exec(url.pathname);
      if (reminderMatch) {
        const [, id] = reminderMatch;
        if (method === 'GET') {
          json(response, 200, { ...store.reminders.status(id), enabled: Boolean(reminderSender), channels: reminderChannels });
          return;
        }
        if (method === 'PUT') {
          const { leadHours, consent, keepOnMove = false, channel = 'sms', secondLeadHours = null } = await parseBody(request);
          if (leadHours !== null && (!Number.isInteger(leadHours) || leadHours < 1 || leadHours > 168
            || consent !== true || typeof keepOnMove !== 'boolean')) {
            throw new HttpError(400, 'Indica da 1 a 168 ore e registra il consenso del paziente.');
          }
          if (leadHours !== null) {
            if (!['sms', 'email'].includes(channel)) throw new HttpError(400, 'Scegli SMS o e-mail.');
            if (secondLeadHours !== null && (!Number.isInteger(secondLeadHours) || secondLeadHours < 1 || secondLeadHours >= leadHours)) {
              throw new HttpError(400, 'Il secondo promemoria deve partire più vicino alla visita del primo.');
            }
            if (!reminderChannels.includes(channel)) {
              throw new HttpError(409, channel === 'sms' ? 'Gateway SMS non configurato.' : 'Gateway e-mail non configurato.');
            }
            if (channel === 'email') communications.requireSender('email');
          }
          const before = store.reminders.status(id);
          // Il consenso dichiarato dallo staff per questa visita resta nell'audit con autore e ora dell'evento.
          response.auditChanges = fieldChanges({ leadMinutes: before.leadMinutes ?? null, channel: before.channel ?? null },
            leadHours === null ? { leadMinutes: null, channel: null }
              : { leadMinutes: leadHours * 60, channel, secondLeadMinutes: secondLeadHours === null ? null : secondLeadHours * 60, consentAttested: true });
          json(response, 200, {
            ...store.reminders.configure(id, leadHours === null ? null : leadHours * 60, language,
              Math.floor(Date.now() / 60_000), keepOnMove, { channel, secondLeadMinutes: secondLeadHours === null ? null : secondLeadHours * 60 }),
            enabled: Boolean(reminderSender), channels: reminderChannels,
          });
          return;
        }
        throw new HttpError(405, 'Metodo non supportato.');
      }
      if (url.pathname === '/api/agenda/arrivals' && method === 'GET') {
        const { start, end } = agendaDay(url.searchParams.get('date') ?? undefined, timeZone);
        json(response, 200, { entries: store.arrivals.list(start, end), operatories: agendaOperatories(language) });
        return;
      }
      const arrivalMatch = appointmentArrivalPath.exec(url.pathname);
      if (arrivalMatch && method === 'PATCH') {
        const body = await parseBody(request);
        if (!['expected', 'arrived', 'seated', 'left'].includes(body.status)) throw new HttpError(400, 'Stato di arrivo non valido.');
        const previous = store.arrivals.stageOf(arrivalMatch[1]);
        const outcome = saved(store.arrivals.update(arrivalMatch[1], versionFrom(body), body.status));
        if (previous !== outcome.status) response.auditChanges = { arrival: [previous, outcome.status] };
        json(response, 200, outcome);
        return;
      }
      const checkinCodeMatch = appointmentCheckinCodePath.exec(url.pathname);
      if (checkinCodeMatch) {
        if (method !== 'POST') throw new HttpError(405, 'Metodo non supportato.');
        const hasBody = Number(request.headers['content-length'] ?? 0) > 0 || Boolean(request.headers['transfer-encoding']);
        const body = hasBody ? await parseBody(request) : {};
        if (Object.keys(body).some(key => key !== 'version')) throw new HttpError(400, 'Dati del codice QR non validi.');
        const result = store.checkin.create(checkinCodeMatch[1], { version: body.version, actor: user?.name ?? 'Demo locale' });
        const checkinUrl = origin + '/checkin?lang=' + encodeURIComponent(language) + '#' + result.token;
        response.auditChanges = { checkinCode: [null, result.expiresAt] };
        json(response, 201, {
          appointmentId: result.appointmentId, url: checkinUrl, pin: result.pin,
          expiresAt: result.expiresAt, expiresMinute: result.expiresMinute,
        });
        return;
      }
      const availabilityMatch = agendaAvailabilityPath.exec(url.pathname);
      if (availabilityMatch) {
        const [, resource, id] = availabilityMatch;
        if (!resource && method === 'GET') {
          const { start, end } = agendaDay(url.searchParams.get('date') ?? undefined, timeZone);
          json(response, 200, { ...store.availability.list(start, end), operatories: agendaOperatories(language) });
          return;
        }
        // Personale non operatore (A11), suoi turni e modelli di turno (G03).
        if (resource === 'staff') {
          if (!id && method === 'GET') {
            json(response, 200, { staff: store.staff.list(), templates: store.staff.templates() });
            return;
          }
          if ((!id && method === 'POST') || (id && method === 'PATCH')) {
            const body = await parseBody(request);
            const person = store.staff.save({ ...body, id: id ?? undefined, version: id ? availabilityVersion(body.version) : undefined });
            json(response, id ? 200 : 201, { person });
            return;
          }
        }
        if (resource === 'staff-shifts') {
          if (!id && method === 'GET') {
            const { start, end } = agendaDay(url.searchParams.get('date') ?? undefined, timeZone);
            json(response, 200, { shifts: store.staff.shifts(start, end) });
            return;
          }
          if (!id && method === 'POST') {
            const { staffId, startMinute, endMinute, note } = await parseBody(request);
            if (typeof staffId !== 'string' || !recordId.test(staffId) || !Number.isSafeInteger(startMinute) || !Number.isSafeInteger(endMinute)
              || startMinute < firstMinute || endMinute > lastMinute || endMinute <= startMinute
              || localDate(startMinute, timeZone) !== localDate(endMinute - 1, timeZone)) {
              throw new HttpError(400, 'Scegli una persona e una fascia valida nello stesso giorno.');
            }
            json(response, 201, { shift: store.staff.addShift({ staffId, startMinute, endMinute, note }) });
            return;
          }
          if (id && method === 'DELETE') {
            const version = url.searchParams.get('version');
            json(response, 200, store.staff.removeShift(id, availabilityVersion(version === null ? NaN : Number(version))));
            return;
          }
        }
        if (resource === 'templates' && ((!id && method === 'POST') || (id && method === 'PATCH'))) {
          const body = await parseBody(request);
          const template = store.staff.saveTemplate({ ...body, id: id ?? undefined, version: id ? availabilityVersion(body.version) : undefined });
          json(response, id ? 200 : 201, { template });
          return;
        }
        // Applica un modello a un operatore o a una persona del personale, dal giorno `from` al giorno `to` compresi.
        if (resource === 'apply-template' && !id && method === 'POST') {
          const { templateId, providerId = null, staffId = null, from, to } = await parseBody(request);
          const target = [providerId, staffId].filter(value => value !== null);
          const first = typeof from === 'string' ? agendaDay(from, timeZone).date : null;
          const last = typeof to === 'string' ? agendaDay(to, timeZone).date : null;
          if (typeof templateId !== 'string' || !recordId.test(templateId) || target.length !== 1
            || typeof target[0] !== 'string' || !recordId.test(target[0]) || !first || !last || last < first || addDays(first, 183) <= last) {
            throw new HttpError(400, 'Scegli modello, persona e un periodo fino a 183 giorni.');
          }
          const ranges = store.staff.templateRanges(templateId, first, last, timeZone);
          const result = providerId ? store.availability.addShifts(providerId, ranges) : store.staff.addShiftsFromRanges(staffId, ranges);
          json(response, 201, { ...result, ...(providerId && { conflicts: upcomingConflicts(store) }) });
          return;
        }
        if (resource === 'providers' && !id && method === 'POST') {
          const { name } = await parseBody(request);
          if (typeof name !== 'string' || !name.trim() || name.trim().length > 80 || /\p{Cc}/u.test(name)) {
            throw new HttpError(400, 'Inserisci un nome operatore valido, fino a 80 caratteri.');
          }
          json(response, 201, { provider: store.availability.addProvider(name.trim()) });
          return;
        }
        if (resource === 'windows' && !id && method === 'POST') {
          const body = await parseBody(request);
          const window = availabilityWindow(body, operatoryIds, timeZone, store.studio.definitions);
          if (body.repeatUntil === undefined) {
            json(response, 201, { window: store.availability.addWindow(window), conflicts: upcomingConflicts(store) });
            return;
          }
          const { weekdays, repeatUntil } = body;
          const { end: until } = typeof repeatUntil === 'string' ? agendaDay(repeatUntil, timeZone) : {};
          if (!until || until <= window.startMinute || until - window.startMinute > 183 * 1440
            || !Array.isArray(weekdays) || !weekdays.length || weekdays.length > 7
            || weekdays.some(day => !Number.isInteger(day) || day < 0 || day > 6)) {
            throw new HttpError(400, 'Scegli i giorni e una data finale entro 183 giorni.');
          }
          json(response, 201, { created: store.availability.addSeries(window, until, weekdays, timeZone), conflicts: upcomingConflicts(store) });
          return;
        }
        if (resource === 'windows' && id && method === 'PATCH') {
          const body = await parseBody(request);
          const window = store.availability.editWindow(id, availabilityVersion(body.version), availabilityWindow(body, operatoryIds, timeZone, store.studio.definitions));
          json(response, 200, { window, conflicts: upcomingConflicts(store) });
          return;
        }
        if (resource === 'windows' && id && method === 'DELETE') {
          const version = url.searchParams.get('version');
          store.availability.removeWindow(id, availabilityVersion(version === null ? NaN : Number(version)));
          json(response, 200, { removed: true, conflicts: upcomingConflicts(store) });
          return;
        }
        // Incolla un blocco tagliato o copiato, anche in serie: tutto o niente.
        if (resource === 'paste' && !id && method === 'POST') {
          const body = await parseBody(request);
          const { sourceId, version, cut = false, providerId = null, operatoryId = null, startMinute, count = 1, unit = 'day' } = body;
          if (typeof sourceId !== 'string' || !recordId.test(sourceId)) throw new HttpError(400, 'Scegli il blocco da incollare.');
          const operator = typeof providerId === 'string' && recordId.test(providerId) && operatoryId === null;
          const chair = operatoryIds.includes(operatoryId) && providerId === null;
          if (!(operator || chair) || !Number.isSafeInteger(startMinute) || startMinute < firstMinute || typeof cut !== 'boolean') {
            throw new HttpError(400, 'Scegli una risorsa e un orario validi per incollare il blocco.');
          }
          if (!Number.isInteger(count) || count < 1 || count > 52 || !['day', 'week'].includes(unit)
            || startMinute + (count * (unit === 'week' ? 7 : 1) + 1) * 1440 > lastMinute) {
            throw new HttpError(400, 'Ripeti il blocco da 1 a 52 volte, per giorni o per settimane.');
          }
          const result = store.availability.pasteBlock({ sourceId, version: availabilityVersion(version), cut, providerId, operatoryId,
            startMinute, count, unit }, timeZone);
          response.auditChanges = { pasted: [cut ? JSON.stringify(result.source) : null, JSON.stringify(result.created.map(item => item.id))] };
          json(response, 201, { created: result.created.length, windows: result.created, conflicts: upcomingConflicts(store) });
          return;
        }
        // Svuota i blocchi del giorno, di tutte le risorse o di una poltrona.
        if (resource === 'clear' && !id && method === 'POST') {
          const { date, operatoryId = null } = await parseBody(request);
          if (typeof date !== 'string' || (operatoryId !== null && !operatoryIds.includes(operatoryId))) {
            throw new HttpError(400, 'Scegli il giorno e, se serve, la poltrona da svuotare.');
          }
          const { date: day } = agendaDay(date, timeZone);
          const removed = store.availability.clearBlocks({ date: day, operatoryId }, timeZone);
          if (removed.length) response.auditChanges = { blocks: [JSON.stringify(removed), null] };
          json(response, 200, { removed: removed.length, conflicts: upcomingConflicts(store) });
          return;
        }
        if (resource === 'repeat' && !id && method === 'POST') {
          const { date, count } = await parseBody(request);
          if (typeof date !== 'string') throw new HttpError(400, 'Scegli il lunedì della settimana da copiare.');
          const { start, date: monday } = agendaDay(date, timeZone);
          if (new Date(monday + 'T00:00:00Z').getUTCDay() !== 1) throw new HttpError(400, 'Scegli il lunedì della settimana da copiare.');
          if (!Number.isInteger(count) || count < 1 || count > 12 || start + (count + 1) * 10080 > lastMinute) {
            throw new HttpError(400, 'Scegli da 1 a 12 settimane valide.');
          }
          json(response, 201, { created: store.availability.repeatWeek(monday, count, timeZone), conflicts: upcomingConflicts(store) });
          return;
        }
        throw new HttpError(405, 'Metodo non supportato.');
      }

      const waitlistMatch = agendaWaitlistPath.exec(url.pathname);
      if (waitlistMatch) {
        const [, id] = waitlistMatch;
        if (!id && method === 'GET') {
          json(response, 200, { entries: store.waitlist.list(Math.floor(Date.now() / 60_000)) });
          return;
        }
        if (!id && method === 'POST') {
          const body = await parseBody(request);
          if (typeof body.appointmentId !== 'string' || !recordId.test(body.appointmentId)
            || typeof body.from !== 'string' || typeof body.to !== 'string') throw new HttpError(400, 'Dati della lista d’attesa non validi.');
          const { start: from } = agendaDay(body.from, timeZone);
          const { end: to } = agendaDay(body.to, timeZone);
          const now = Math.ceil(Date.now() / 60_000);
          if (from >= to || to - from > 31 * 1440 || to <= now) {
            throw new HttpError(400, 'Scegli un periodo di massimo 31 giorni con date future.');
          }
          json(response, 201, { id: store.waitlist.add({ appointmentId: body.appointmentId, from, to, now }) });
          return;
        }
        if (id && method === 'DELETE') {
          store.waitlist.remove(id);
          json(response, 200, { removed: true });
          return;
        }
        throw new HttpError(405, 'Metodo non supportato.');
      }

      const viewsMatch = agendaViewsPath.exec(url.pathname);
      if (viewsMatch) {
        const actor = user?.sub ?? 'demo';
        const [, id] = viewsMatch;
        if (!id && method === 'GET') {
          json(response, 200, { views: store.savedViews.list(actor) });
          return;
        }
        if (!id && method === 'POST') {
          const { name, view, providerId = null, operatoryId = null, status = '' } = await parseBody(request);
          if (typeof name !== 'string' || !name.trim() || name.trim().length > 50 || /\p{Cc}/u.test(name)
            || !['grid', 'list', 'week'].includes(view) || (operatoryId !== null && !operatoryIds.includes(operatoryId))
            || (!['', 'scheduled', 'broken', 'completed', 'arrived', 'seated', 'left', 'hygiene', 'new-patient'].includes(status)
              && !store.confirmations.isStatus(status, { includeInactive: true }))
            || (providerId !== null && (typeof providerId !== 'string' || !recordId.test(providerId)))) {
            throw new HttpError(400, 'Nome o filtri della vista non validi.');
          }
          if (providerId) store.availability.requireProvider(providerId);
          json(response, 201, { view: store.savedViews.add(actor, { name: name.trim(), view, providerId, operatoryId, status }) });
          return;
        }
        if (id && method === 'DELETE') {
          store.savedViews.remove(actor, id);
          json(response, 200, { removed: true });
          return;
        }
        throw new HttpError(405, 'Metodo non supportato.');
      }

      if (url.pathname === '/api/agenda/waitlist-matches' && method === 'GET') {
        const params = url.searchParams;
        const slot = placement({ operatoryId: params.get('operatoryId'), startMinute: Number(params.get('startMinute')) }, operatoryIds);
        const duration = Number(params.get('duration'));
        if (!Number.isInteger(duration) || duration < 5 || duration > 540 || duration % 5) {
          throw new HttpError(400, 'Inserisci una durata valida, da 5 a 540 minuti.');
        }
        json(response, 200, { entries: store.findWaitlistMatches({ ...slot, duration, now: Math.ceil(Date.now() / 60_000) }) });
        return;
      }

      // Note del paziente in agenda (E01): poltrona, ora e durata come una visita, ma senza occupare la poltrona.
      if (url.pathname === '/api/agenda/notes') {
        if (method !== 'POST') throw new HttpError(405, 'Metodo non supportato.');
        const body = await parseBody(request);
        if (Object.keys(body).some(key => !['patientId', 'operatoryId', 'startMinute', 'duration', 'text'].includes(key))) {
          throw new HttpError(400, 'Dati della nota del paziente non validi.');
        }
        const { startMinute, operatoryId } = placement(body, operatoryIds);
        const patient = typeof body.patientId === 'string' && store.patients.get(body.patientId);
        if (!patient) throw new HttpError(400, 'Seleziona un paziente registrato.');
        response.auditTarget = patient.id;
        json(response, 201, { note: store.patientNotes.create({ ...body, patientId: patient.id, operatoryId, startMinute },
          user?.name ?? 'Demo locale') });
        return;
      }

      const patientNoteMatch = new RegExp('^/api/agenda/notes/(' + uuid + ')$').exec(url.pathname);
      if (patientNoteMatch) {
        if (method !== 'PATCH') throw new HttpError(405, 'Metodo non supportato.');
        const body = await parseBody(request);
        if (!Number.isSafeInteger(body.version) || body.version < 1
          || Object.keys(body).some(key => !['version', 'text', 'done', 'removed'].includes(key))
          || (body.removed !== undefined && body.removed !== true)) {
          throw new HttpError(400, 'Dati della nota del paziente non validi.');
        }
        const before = store.patientNotes.get(patientNoteMatch[1]);
        if (before) response.auditTarget = before.patientId;
        json(response, 200, { note: store.patientNotes.change(patientNoteMatch[1], body, user?.name ?? 'Demo locale') });
        return;
      }

      if (url.pathname === '/api/agenda/planned-visits') {
        if (method === 'GET') {
          const patientId = url.searchParams.get('patientId');
          if (patientId !== null && !recordId.test(patientId)) throw new HttpError(400, 'Paziente non valido.');
          json(response, 200, { visits: store.plannedVisits.list({ patientId }) });
          return;
        }
        if (method !== 'POST') throw new HttpError(405, 'Metodo non supportato.');
        const body = await parseBody(request);
        const input = plannedVisitFields(body, store);
        if (input.planId !== null && !permissions.includes('workflow:write')) throw new HttpError(403, 'Operazione non consentita per il tuo ruolo.');
        response.auditTarget = input.patientId;
        json(response, 201, { visit: store.plannedVisits.create(input, user?.name ?? 'Demo locale') });
        return;
      }

      const plannedVisitMatch = new RegExp('^/api/agenda/planned-visits/(' + uuid + ')$').exec(url.pathname);
      if (plannedVisitMatch) {
        if (method !== 'PATCH') throw new HttpError(405, 'Metodo non supportato.');
        const body = await parseBody(request);
        if (body.removed !== true || Object.keys(body).some(key => !['removed', 'version'].includes(key))) {
          throw new HttpError(400, 'Si può solo togliere una visita pianificata.');
        }
        if (!Number.isSafeInteger(body.version) || body.version < 1) throw new HttpError(400, 'Versione della visita pianificata non valida.');
        const visit = store.plannedVisits.remove(plannedVisitMatch[1], body.version);
        response.auditTarget = visit.patientId;
        json(response, 200, { visit });
        return;
      }

      if (url.pathname === '/api/agenda/insurance-verification') {
        if (method === 'GET') {
          const days = Number(url.searchParams.get('days') ?? 7);
          if (!Number.isInteger(days) || days < 1 || days > 92) throw new HttpError(400, 'Indica da 1 a 92 giorni.');
          json(response, 200, { appointments: store.appointmentInsurance.worklist(days) });
        } else if (method === 'POST') {
          const body = await parseBody(request);
          const coverage = store.insurance.recordVerification(body, user?.sub ?? 'demo');
          response.auditTarget = coverage.id;
          json(response, 200, { coverage });
        } else throw new HttpError(405, 'Metodo non supportato.');
        return;
      }

      const withAppointmentInsurance = result => {
        if (!permissions.includes('insurance:read') || !(url.searchParams.get('include') ?? '').split(',').includes('insurance')) {
          return result;
        }
        return { ...result, appointment: store.appointmentInsurance.decorate([result.appointment])[0] };
      };

      if (url.pathname === '/api/agenda/planned') {
        if (method !== 'GET') throw new HttpError(405, 'Metodo non supportato.');
        const minDays = url.searchParams.get('minDays') || '0';
        const providerId = url.searchParams.get('providerId') || null;
        if (!/^\d+$/.test(minDays) || !Number.isSafeInteger(Number(minDays)) || (providerId && !recordId.test(providerId))) {
          throw new HttpError(400, 'Controlla i filtri dei piani da prenotare.');
        }
        json(response, 200, { plans: store.planned({ minDays: Number(minDays), providerId }) });
        return;
      }

      if (url.pathname === '/api/agenda/household-recall') {
        if (method !== 'GET' && method !== 'POST') throw new HttpError(405, 'Metodo non supportato.');
        const params = url.searchParams;
        if (method === 'GET' && !params.has('date')) {
          const patientId = params.get('patientId');
          const recallId = params.get('recallId');
          if (!recordId.test(patientId) || !recordId.test(recallId)) throw new HttpError(400, 'Seleziona un richiamo valido.');
          json(response, 200, { recalls: store.recallBooking.candidates(patientId, recallId) });
          return;
        }
        const body = method === 'POST' ? await parseBody(request) : {
          date: params.get('date'), recallId: params.get('recallId') || undefined,
          patientIds: params.getAll('patientId'), operatoryIds: params.getAll('operatoryId'),
          notBefore: params.has('notBefore') ? Number(params.get('notBefore')) : undefined,
        };
        const { patientIds, date, operatoryIds: chairs, notBefore, recallId, expectedSlots } = body;
        const distinct = (ids, minimum) => Array.isArray(ids) && ids.length >= minimum
          && new Set(ids).size === ids.length && ids.every(id => typeof id === 'string');
        if (!distinct(patientIds, 2) || !patientIds.every(id => recordId.test(id)) || !distinct(chairs, 1)
          || typeof date !== 'string' || (notBefore !== undefined && !Number.isSafeInteger(notBefore))
          || (recallId !== undefined && (typeof recallId !== 'string' || !recordId.test(recallId)))
          || (expectedSlots !== undefined && (!Array.isArray(expectedSlots) || expectedSlots.length !== patientIds.length
            || expectedSlots.some(slot => !slot || !Number.isSafeInteger(slot.startMinute) || !chairs.includes(slot.operatoryId))))) {
          throw new HttpError(400, 'Controlla pazienti, data e poltrone del nucleo.');
        }
        agendaDay(date, timeZone);
        const input = { patientIds, date, operatoryIds: chairs, notBefore, recallId, expectedSlots };
        if (method === 'GET') {
          json(response, 200, { slots: applyInput(() => store.recallBooking.proposal(input)) });
        } else {
          const appointments = applyInput(() => store.recallBooking.book(input, user));
          response.auditTarget = patientIds[0];
          json(response, 201, { appointments });
        }
        return;
      }

      if (url.pathname === '/api/agenda/openings' && method === 'GET') {
        const params = url.searchParams;
        const { start: from, date: firstDate } = agendaDay(params.get('from') ?? undefined, timeZone);
        const { end: to } = agendaDay(params.get('to') ?? undefined, timeZone);
        const providerId = params.get('providerId') || null;
        const anyProvider = params.get('providerMode') === 'any';
        const appointmentId = params.get('appointmentId') || undefined;
        const chair = params.get('operatoryId') || null;
        const typeId = params.get('typeId') || null;
        const duration = Number(params.get('duration'));
        // Senza una fascia indicata vale l'orario di apertura dello studio.
        const dailyStart = Number(params.get('dailyStart') ?? 0);
        const dailyEnd = Number(params.get('dailyEnd') ?? 1440);
        const notBefore = Math.max(from, Math.ceil(Date.now() / 60_000));
        const notAfter = params.has('before') ? Number(params.get('before')) : to;
        if (to <= from || to - from > 31 * 1440 || !Number.isInteger(duration) || duration < 5 || duration > 540
          || duration % 5 || !Number.isInteger(dailyStart) || !Number.isInteger(dailyEnd)
          || dailyStart < 0 || dailyEnd > 1440 || dailyEnd <= dailyStart || !Number.isSafeInteger(notAfter)
          || (providerId && (!recordId.test(providerId) || anyProvider))
          || (appointmentId && !recordId.test(appointmentId)) || (chair && !operatoryIds.includes(chair))) {
          throw new HttpError(400, 'Controlla date, orari e durata della ricerca.');
        }
        if (typeId && !store.studio.appointmentTypes.list().some(type => type.id === typeId)) {
          throw new HttpError(400, 'Scegli un tipo di appuntamento attivo.');
        }
        const slots = store.findOpenings({
          from, to, providerId, anyProvider, appointmentId, duration, dailyStart, dailyEnd, notBefore, notAfter, typeId,
          operatoryIds: chair ? [chair] : operatoryIds, firstDate, timeZone,
          openingHours: store.studio.settings.get().openingHours,
        });
        json(response, 200, { slots });
        return;
      }

      if (await taskRoutes({ request, response, url, user, permissions, today: studioToday(timeZone) })) return;
      if (await billingRoutes({ request, response, url, user, permissions, today: studioToday(timeZone) })) return;
      if (await depositRoutes({ request, response, url, user, translate: label => translate(language, label) })) return;
      if (await inventoryRoutes({ request, response, url, user })) return;
      if (await mailRoutes({ request, response, url, user })) return;
      if (await backupRoutes({ request, response, url, user })) return;
      if (await insuranceRoutes({ request, response, url, user, permissions, translateError: message => translateError(language, message) })) return;
      if (await timeclockRoutes({ request, response, url, user, permissions, today: studioToday(timeZone), timeZone, translate: label => translate(language, label) })) return;

      // Produzione del giorno: programmata, eseguita e obiettivo per operatore (permesso Report).
      if (url.pathname === '/api/agenda/production') {
        if (method !== 'GET') throw new HttpError(405, 'Metodo non supportato.');
        json(response, 200, store.production.day(agendaDay(url.searchParams.get('date') ?? undefined, timeZone)));
        return;
      }
      // Vista mensile: riepilogo per giorno e poltrona, calcolato con le stesse letture della settimana.
      if (url.pathname === '/api/agenda/month') {
        if (method !== 'GET') throw new HttpError(405, 'Metodo non supportato.');
        const { date } = agendaDay(url.searchParams.get('date') ?? undefined, timeZone);
        const dates = monthDates(date);
        const start = agendaDay(dates[0], timeZone).start;
        const end = agendaDay(dates.at(-1), timeZone).end;
        const operatories = agendaOperatories(language);
        json(response, 200, {
          month: date.slice(0, 7), date, timeZone, operatories,
          days: monthSummary({ date, appointments: store.agendaList(start, end), windows: store.availability.list(start, end).windows,
            operatories, openingHours: store.studio.settings.get().openingHours, timeZone }),
        });
        return;
      }
      if (url.pathname === '/api/agenda') {
        if (method === 'GET') {
          const { date, start, end } = agendaDay(url.searchParams.get('date') ?? undefined, timeZone);
          const days = url.searchParams.get('days');
          if (days !== null && days !== '7') throw new HttpError(400, 'Periodo agenda non valido.');
          const until = days ? Math.min(lastMinute, agendaDay(addDays(date, 7), timeZone).start) : end;
          let appointments = store.agendaList(start, until);
          const include = (url.searchParams.get('include') ?? '').split(',');
          if (include.includes('confirmations')) appointments = store.confirmations.decorate(appointments);
          if (include.includes('arrivals')) appointments = store.arrivals.decorate(appointments);
          // Indicatore dei casi di laboratorio sulla scheda: solo per chi consulta la Cartella clinica.
          if (include.includes('lab') && permissions.includes('clinical:read')) appointments = store.laboratory.decorate(appointments);
          if (include.includes('insurance') && permissions.includes('insurance:read')) {
            appointments = store.appointmentInsurance.decorate(appointments);
          }
          // Stampa dell'agenda: telefono del paziente solo per chi consulta le anagrafiche.
          if (include.includes('phones') && permissions.includes('patients:read')) {
            const phones = new Map();
            appointments = appointments.map(item => {
              if (!item.patientId) return item;
              if (!phones.has(item.patientId)) phones.set(item.patientId, store.patients.get(item.patientId)?.phone ?? '');
              return { ...item, patientPhone: phones.get(item.patientId) };
            });
          }
          // Le poltrone disattivate compaiono solo se hanno appuntamenti nel periodo, così lo storico resta visibile.
          const shownChairs = agendaOperatories(language);
          const extraChairs = new Set(appointments.map(item => item.operatoryId).filter(id => !operatoryIds.includes(id)));
          const inactiveChairs = store.studio.operatories.list({ includeInactive: true })
            .filter(chair => extraChairs.has(chair.id))
            .map(chair => ({ id: chair.id, name: translate(language, '{0} (disattivata)', chair.name || chair.id), inactive: true }));
          const knownInactive = new Set(inactiveChairs.map(chair => chair.id));
          const missingChairs = [...extraChairs].filter(id => !knownInactive.has(id))
            .map(id => ({ id, name: translate(language, '{0} (poltrona mancante)', id), inactive: true }));
          json(response, 200, {
            appointments,
            operatories: [...shownChairs, ...inactiveChairs, ...missingChairs], date, timeZone,
            openingHours: store.studio.settings.get().openingHours,
            appointmentTypes: store.studio.appointmentTypes.list({ includeInactive: true }),
            appointmentFields: store.studio.appointmentFields.list({ includeInactive: true }),
            ...(include.includes('availability') && store.availability.list(start, until)),
            ...(include.includes('notes') && { patientNotes: store.patientNotes.list(start, until) }),
            ...(include.includes('staff') && { staffShifts: store.staff.shifts(start, until) }),
          });
          return;
        }
        if (method === 'POST') {
          let body = await parseBody(request);
          // Copia della struttura (pinboard): il server legge l'appuntamento di origine e prepara la nuova visita.
          let copy;
          if (Object.hasOwn(body, 'copyOf')) {
            copy = copiedAppointment(body, store, permissions);
            body = copy.body;
          }
          let planned;
          if (Object.hasOwn(body, 'plannedVisitId')) {
            planned = plannedAppointment(body, store, permissions);
            body = planned.body;
          }
          const { planId, recallId, recallVersion } = body;
          if (recallId !== undefined && (typeof recallId !== 'string' || !recordId.test(recallId)
            || !Number.isSafeInteger(recallVersion) || recallVersion < 1)) {
            throw new HttpError(400, 'Seleziona un richiamo valido.');
          }
          if (planId !== undefined) {
            if (!permissions.includes('workflow:write')) throw new HttpError(403, 'Operazione non consentita per il tuo ruolo.');
            if (typeof planId !== 'string' || !recordId.test(planId)) throw new HttpError(400, 'Identificativo del piano non valido.');
          }
          const pattern = visitPattern(body.pattern);
          const patient = typeof body.patientId === 'string' && store.patients.get(body.patientId);
          if (!patient) throw new HttpError(400, 'Seleziona un paziente registrato.');
          response.auditTarget = patient.id;
          const patientName = patient.firstName + ' ' + patient.lastName;
          const candidate = {
            ...placement(body, operatoryIds), ...appointmentType(body, store.studio), ...appointmentNote(body), ...appointmentDetails(body),
            ...(Object.hasOwn(body, 'customFields') && { customFields: body.customFields }),
            patientId: patient.id, patientName, pattern, status: 'scheduled',
          };
          const options = { planId, includeInsurance: permissions.includes('insurance:read'), insuranceSelection: body.insurance,
            ...(copy && { customFieldsSource: copy.sourceId }) };
          const result = applyInput(() => planned ? store.plannedVisits.schedule(candidate, planned.plannedVisitId, planned.plannedVersion, options)
            : recallId === undefined ? store.save(candidate, options) : store.recallBooking.single(candidate, recallId, recallVersion, options));
          if (result.appointment) response.auditChanges = fieldChanges({}, result.appointment);
          const origin = copy ?? planned;
          json(response, 201, { ...withAppointmentInsurance(saved(result)), ...(origin && { planLinked: origin.body.planId !== undefined, planSkipped: origin.planSkipped }) });
          return;
        }
        throw new HttpError(405, 'Metodo non supportato.');
      }

      const workflowMatch = appointmentTreatmentPath.exec(url.pathname);
      if (workflowMatch) {
        const [, id, completion] = workflowMatch;
        const options = { includeInsurance: permissions.includes('insurance:read') };
        if (!completion && method === 'GET') {
          json(response, 200, store.workflow.detail(id, options));
          return;
        }
        if (method === 'POST') {
          const body = await parseBody(request);
          const version = versionFrom(body);
          const { patientId } = store.get(id) ?? {};
          const result = recorded(() => patientId ? [store.get(id), ...chartRows(patientId)] : [], () => completion
            ? store.workflow.complete(id, version, body.positions ?? [], body.procedures ?? [], user)
            : store.workflow.assign(id, version, body.planId, options));
          json(response, 200, result);
          return;
        }
        throw new HttpError(405, 'Metodo non supportato.');
      }
      // Foglio di percorso della visita: ogni sezione compare solo con il permesso del modulo da cui proviene.
      const routeSheetMatch = routeSheetPath.exec(url.pathname);
      if (routeSheetMatch) {
        if (method !== 'GET') throw new HttpError(405, 'Metodo non supportato.');
        const visit = store.get(routeSheetMatch[1]);
        if (!visit) throw new HttpError(404, 'Appuntamento non trovato.');
        if (!visit.patientId) throw new HttpError(409, 'L’appuntamento non è collegato a una scheda paziente.');
        const { patientId } = visit;
        const chairs = store.studio.operatories.list({ includeInactive: true });
        const chairIndex = chairs.findIndex(chair => chair.id === visit.operatoryId);
        const people = new Map(store.availability.providers().map(person => [person.id, person.name]));
        const type = visit.typeId ? store.studio.appointmentTypes.list({ includeInactive: true }).find(item => item.id === visit.typeId) : null;
        const sheet = {
          appointment: {
            id: visit.id, startMinute: visit.startMinute, endMinute: visit.startMinute + visit.pattern.length * 5, status: visit.status,
            patientName: visit.patientName, note: visit.note ?? '',
            operatory: chairIndex === -1 ? '' : chairs[chairIndex].name || translate(language, 'Poltrona {0}', chairIndex + 1),
            provider: people.get(visit.providerId) ?? '', hygienist: people.get(visit.hygienistId) ?? '',
            assistant: people.get(visit.assistantId) ?? '', type: type?.name ?? '',
          },
        };
        if (permissions.includes('patients:read')) {
          const patient = store.patientRegistry.get(patientId);
          if (patient) {
            sheet.patient = Object.fromEntries(['id', 'firstName', 'lastName', 'birthDate', 'phone', 'address', 'postalCode', 'city', 'country']
              .map(field => [field, patient[field] ?? '']));
          }
          sheet.alerts = store.patientAlerts.list(patientId).map(({ text, severity }) => ({ text, severity }));
          // Tutori del paziente, come nella griglia del desktop.
          sheet.guardians = store.patientRelationships.guardiansOf(patientId).map(({ name, degree }) => ({ name, degree }));
          sheet.fields = filledFields(store, patientId, 'appointment');
          // Etichetta del nucleo: garante oggi, altrimenti il paziente stesso.
          const recipient = store.statementRecipient(patientId, studioToday(timeZone));
          if (recipient) {
            sheet.household = Object.fromEntries(['firstName', 'lastName', 'address', 'postalCode', 'city', 'country', 'role']
              .map(field => [field, recipient[field] ?? '']));
          }
        }
        if (permissions.includes('clinical:read')) sheet.allergies = store.clinical.get(patientId).profile.allergies ?? '';
        if (permissions.includes('workflow:read') && visit.status === 'scheduled') {
          const detail = store.workflow.detail(visit.id);
          const plan = detail.plans.find(item => item.id === detail.planId);
          sheet.procedures = (plan?.lines ?? []).map(line => ({ code: line.code, label: line.label ?? line.code,
            tooth: line.tooth ?? '', surfaces: line.surfaces ?? '' }));
          sheet.plan = plan?.title ?? '';
        }
        if (permissions.includes('account:read')) sheet.balanceCents = store.account.get(patientId).balanceCents;
        if (permissions.includes('recalls:read')) sheet.nextRecall = store.recalls.nextPending(patientId);
        json(response, 200, sheet);
        return;
      }
      // Storico dell'appuntamento, anche dopo l'eliminazione, con i nomi attuali di poltrone, operatori e tipi.
      const historyPathMatch = appointmentHistoryPath.exec(url.pathname);
      if (historyPathMatch) {
        if (method !== 'GET') throw new HttpError(405, 'Metodo non supportato.');
        const [, id] = historyPathMatch;
        const events = store.appointmentHistory.list(id);
        if (!events.length && !store.get(id)) throw new HttpError(404, 'Appuntamento non trovato.');
        const names = rows => Object.fromEntries(rows.map(row => [row.id, row.name]));
        json(response, 200, { events, names: {
          operatoryId: names(store.studio.operatories.list({ includeInactive: true })
            .map((chair, index) => ({ id: chair.id, name: chair.name || translate(language, 'Poltrona {0}', index + 1) }))),
          providerId: names(store.availability.providers()),
          hygienistId: names(store.availability.providers()),
          assistantId: names(store.availability.providers()),
          typeId: names(store.studio.appointmentTypes.list({ includeInactive: true })),
          customFields: Object.fromEntries(store.studio.appointmentFields.list({ includeInactive: true }).map(field => [field.id, field.name])),
          confirmation: names(store.studio.definitions.list('confirmation-status', { includeInactive: true })
            .map(row => ({ id: row.id, name: translate(language, row.name) }))),
        } });
        return;
      }
      if (url.pathname === '/api/agenda/unscheduled' && method === 'GET') {
        json(response, 200, { appointments: store.unscheduled() });
        return;
      }
      const rescheduleMatch = reschedulePath.exec(url.pathname);
      if (rescheduleMatch && method === 'POST') {
        const [, id, action] = rescheduleMatch;
        const body = await parseBody(request);
        const version = versionFrom(body);
        if (action === 'unscheduled-close') {
          const outcome = store.closeUnscheduledVisit(id, version);
          if (outcome === 'missing') throw new HttpError(404, 'Appuntamento non trovato.');
          if (outcome !== 'closed') throw new HttpError(409, 'L’appuntamento è cambiato o non è più da riprogrammare.');
          json(response, 200, { appointments: store.unscheduled() });
          return;
        }
        const change = placement(body, operatoryIds);
        if (Object.hasOwn(body, 'pattern')) change.pattern = visitPattern(body.pattern);
        const result = store.reschedule(id, version, change, { actor: user });
        if (result.notUnscheduled) throw new HttpError(409, 'La visita non è disdetta o è già stata riprogrammata.');
        json(response, 201, saved(result));
        return;
      }
      const appointmentMatch = appointmentPath.exec(url.pathname);
      if (appointmentMatch && method === 'GET') {
        const appointment = store.get(appointmentMatch[1]);
        if (!appointment) throw new HttpError(404, 'Appuntamento non trovato.');
        json(response, 200, withAppointmentInsurance({ appointment }));
        return;
      }
      if (appointmentMatch && (method === 'PATCH' || method === 'DELETE')) {
        const [, id] = appointmentMatch;
        const body = await parseBody(request);
        const version = versionFrom(body);
        if (method === 'DELETE') {
          // Dopo l'eliminazione l'appuntamento non esiste più: l'audit lo collega al paziente.
          const deleting = store.get(id);
          if (deleting?.patientId) response.auditTarget = deleting.patientId;
          const removed = saved(store.remove(id, version));
          response.auditChanges = fieldChanges(deleting, {});
          json(response, 200, removed);
          return;
        }
        let change;
        if (Object.hasOwn(body, 'status')) {
          if (body.status !== 'broken' || ['startMinute', 'operatoryId', 'providerId', 'pattern', 'typeId', 'note', 'hygienistId', 'assistantId', 'isHygiene', 'color',
            'isNewPatient', 'timeLocked', 'requestedArrival', 'insurance', 'customFields'].some(key => Object.hasOwn(body, key))) {
            throw new HttpError(400, 'La disdetta deve essere inviata separatamente dallo spostamento.');
          }
          // Mancato o disdetto ed esito, come nel desktop; senza indicazioni vale il comportamento precedente.
          const { brokenKind = null, brokenOutcome = null } = body;
          if ((brokenKind !== null && !['missed', 'cancelled'].includes(brokenKind))
            || (brokenOutcome !== null && !['unscheduled', 'kept', 'removed'].includes(brokenOutcome))) {
            throw new HttpError(400, 'Indica se la visita è mancata o disdetta e dove va l’appuntamento.');
          }
          change = { status: 'broken', brokenKind, brokenOutcome };
        } else {
          change = { ...placement(body, operatoryIds), ...appointmentType(body, store.studio), ...appointmentNote(body), ...appointmentDetails(body),
            ...(Object.hasOwn(body, 'customFields') && { customFields: body.customFields }) };
          if (Object.hasOwn(body, 'pattern')) change.pattern = visitPattern(body.pattern);
        }
        const { waitlistId } = body;
        if (waitlistId !== undefined && (change.status || typeof waitlistId !== 'string' || !recordId.test(waitlistId))) {
          throw new HttpError(400, 'Dati della lista d’attesa non validi.');
        }
        const before = store.get(id);
        const result = applyInput(() => store.save({ id, version, ...change }, { actor: user, waitlistId, insuranceSelection: body.insurance }));
        if (result.appointment) response.auditChanges = fieldChanges(before, result.appointment);
        json(response, 200, withAppointmentInsurance(saved(result)));
        return;
      }
      throw new HttpError(404, 'Risorsa non trovata.');
    } catch (error) {
      if (error instanceof HttpError || error instanceof AuthHttpError || error instanceof AccountPriceChangedError
        || error instanceof ProcedureCatalogError || error instanceof TreatmentWorkflowError
        || error instanceof AvailabilityError || error instanceof PatientError || error instanceof AllocationError
        || error instanceof AccountEntryError || error instanceof FinancialNoteError || error instanceof AccountToolError || error instanceof OrthoCaseError || error instanceof StudioError || error instanceof DefinitionError || error instanceof FeeScheduleError || error instanceof TemplateError || error instanceof MountError || error instanceof ApiTokenError || error instanceof AccessError
        || error instanceof ProgramLinkError || error instanceof Hl7Error || error instanceof CommunicationError || error instanceof CaptureError
        || error instanceof ClinicalProcedureError || error instanceof TaskError || error instanceof IntercomError || error instanceof TimeclockError || error instanceof BillingError || error instanceof DepositError || error instanceof InventoryError || error instanceof BackupError || error instanceof PlannedVisitError || error instanceof PatientNoteError || error instanceof OrthoChartError || error instanceof ClaimError) {
        json(response, error.status, { error: translateError(language, error.message), ...error.details });
      } else {
        console.error('Agenda demo:', error.code ?? error.name);
        json(response, 500, { error: translate(language, 'Errore interno dell’agenda.') });
      }
    }
  }
  server.deliverHl7 = deliverHl7;
  server.hl7Pending = () => hl7Dispatch;
  server.auditAvailable = () => auditAvailable;
  server.captures = captures;
  server.receiveHl7 = hl7InboundHandler(store, { audit, auditAvailable: () => auditAvailable });
  return server;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const filename = process.env.AGENDA_DB ?? join(homedir(), '.opendental-web-demo', 'agenda.sqlite');
  const publicOrigin = process.env.OPENDENTAL_PUBLIC_ORIGIN;
  const accountsPath = process.env.OPENDENTAL_LOCAL_ACCOUNTS;
  const secretPath = process.env.OPENDENTAL_OIDC_CLIENT_SECRET_FILE;
  const bind = process.env.AGENDA_BIND ?? bindAddress;
  const port = Number(process.env.AGENDA_PORT ?? 3080);
  const loopbackPort = process.env.AGENDA_LOOPBACK_PORT === undefined
    ? undefined : Number(process.env.AGENDA_LOOPBACK_PORT);
  const oidcRequested = publicOrigin || process.env.OPENDENTAL_OIDC_ISSUER
    || process.env.OPENDENTAL_OIDC_CLIENT_ID || process.env.OPENDENTAL_OIDC_CLIENT_SECRET
    || secretPath || process.env.OPENDENTAL_OIDC_ACR;
  const mode = process.env.OPENDENTAL_AUTH ?? (oidcRequested ? 'oidc' : accountsPath ? 'local' : 'demo');
  if (!['demo', 'oidc', 'local'].includes(mode)) throw new TypeError('OPENDENTAL_AUTH deve essere demo, oidc o local.');
  if (mode !== 'oidc' && oidcRequested) throw new TypeError('La configurazione del provider richiede OPENDENTAL_AUTH=oidc.');
  if (bind !== bindAddress && (bind !== '0.0.0.0' || (mode !== 'oidc' && (mode !== 'local' || loopbackPort === undefined)))) {
    throw new TypeError('Il bind esterno richiede OIDC o account locali con una porta pubblicata su loopback.');
  }
  let oidc;
  let localAuth;
  const idleTimeout = idleTimeoutFrom(process.env.OPENDENTAL_SESSION_IDLE_MINUTES);
  const mfaPolicy = process.env.OPENDENTAL_LOCAL_MFA ?? 'optional';
  if (!['optional', 'required'].includes(mfaPolicy)) throw new TypeError('OPENDENTAL_LOCAL_MFA deve valere optional o required.');
  if (filename !== ':memory:') mkdirSync(dirname(resolve(filename)), { recursive: true, mode: 0o700 });
  // OPENDENTAL_TIMEZONE imposta il fuso iniziale; poi vale quello salvato in Tabelle → Impostazioni dello studio.
  // Collegamenti a programmi terzi: schemi personalizzati ammessi (per esempio "myimaging,dexis").
  const programLinkSchemes = parseAllowedSchemes(process.env.OPENDENTAL_PROGRAM_LINK_SCHEMES ?? '');
  // Interfaccia HL7 v2: destinazione MLLP in uscita e ascolto MLLP in entrata (facoltativo, su loopback se non indicato).
  const hl7Port = (name, value) => {
    const port = Number(value);
    if (!/^\d+$/.test(String(value)) || port < 1 || port > 65535) throw new TypeError(name + ' deve essere una porta TCP valida.');
    return port;
  };
  const hl7Outbound = process.env.OPENDENTAL_HL7_OUTBOUND_HOST || process.env.OPENDENTAL_HL7_OUTBOUND_PORT ? {
    host: process.env.OPENDENTAL_HL7_OUTBOUND_HOST || bindAddress,
    port: hl7Port('OPENDENTAL_HL7_OUTBOUND_PORT', process.env.OPENDENTAL_HL7_OUTBOUND_PORT),
  } : null;
  const hl7Inbound = process.env.OPENDENTAL_HL7_INBOUND_PORT ? {
    host: process.env.OPENDENTAL_HL7_INBOUND_HOST || bindAddress,
    port: hl7Port('OPENDENTAL_HL7_INBOUND_PORT', process.env.OPENDENTAL_HL7_INBOUND_PORT),
  } : null;
  const captureDevices = captureDevicesFromEnv(process.env);
  // Copie di sicurezza: cartella e soglia dell'avviso. Un ripristino chiesto dalla pagina si esegue ora, a database chiuso.
  const backupOptions = filename === ':memory:' ? null : { directory: process.env.OPENDENTAL_BACKUP_DIR || undefined };
  const restored = backupOptions && await applyRequestedRestore(filename, backupOptions);
  const store = createAgendaStore(filename, { defaultTimeZone: process.env.OPENDENTAL_TIMEZONE || undefined, programLinkSchemes });
  const backups = backupOptions && createBackupService({ ...backupOptions, database: filename, runs: store.backupRuns,
    ...(process.env.OPENDENTAL_BACKUP_WARN_DAYS && { warnDays: Number(process.env.OPENDENTAL_BACKUP_WARN_DAYS) }) });
  if (restored) {
    store.audit.add({ actor: restored.actor, operation: 'backup:restore', status: restored.error ? 500 : 200,
      changes: { [restored.error ? 'ripristino non riuscito' : 'ripristino eseguito']: [null, restored.name] } });
    if (restored.error) {
      console.error('Ripristino non riuscito, restano i dati attuali: ' + restored.error);
      store.backupRuns.add({ name: restored.name, actor: restored.actor, createdAt: new Date().toISOString(),
        error: 'Il ripristino richiesto non è riuscito: l’archivio non è cambiato.' });
    } else console.log('Copia ripristinata: ' + restored.name + '. Database precedente in ' + restored.previous);
  }
  store.hl7.configure({ outbound: hl7Outbound, inbound: hl7Inbound });
  if (mode === 'oidc') {
    const secret = process.env.OPENDENTAL_OIDC_CLIENT_SECRET;
    if (secretPath && secret) throw new TypeError('Indica il segreto OIDC tramite una sola fonte.');
    oidc = await createOidcAuth({
      origin: publicOrigin,
      issuer: process.env.OPENDENTAL_OIDC_ISSUER,
      clientId: process.env.OPENDENTAL_OIDC_CLIENT_ID,
      clientSecret: secretPath ? (await readFile(secretPath, 'utf8')).replace(/\r?\n$/, '') : secret,
      requiredAcr: process.env.OPENDENTAL_OIDC_ACR,
    }, { idleTimeout, sessionBackend: store.sessions, onIdentity: store.access.recordPerson });
  }
  if (mode === 'local') {
    // Il file serve alla prima apertura; dopo valgono gli utenti di Tabelle › Utenti e gruppi e un file assente o errato
    // non ferma il server. Per recuperare un account dal file c'è auth/recover-account.mjs.
    const existing = store.access.hasLocalUsers();
    if (!accountsPath && !existing) throw new TypeError('Imposta OPENDENTAL_LOCAL_ACCOUNTS sul file JSON degli account locali.');
    if (accountsPath) {
      try {
        const accounts = readAccounts(JSON.parse((await readFile(accountsPath, 'utf8')).replace(/^\uFEFF/, '')));
        const { imported, ignored } = store.access.importAccounts(accounts);
        if (imported) {
          store.audit.add({ actor: 'local-accounts', operation: 'users:import', status: 200,
            changes: { utenti: [null, accounts.map(account => account.username).join(', ')] } });
          console.log('Account locali importati dal file: ' + imported);
        } else if (ignored.length) {
          console.warn('Account del file non presenti in Utenti e gruppi (non importati): ' + ignored.join(', '));
        }
      } catch (error) {
        if (!existing) throw error;
        console.warn('File degli account locali non letto, restano validi gli utenti dell’archivio: ' + (error.code ?? error.message));
      }
    }
    localAuth = createLocalAuth(store.access.directory, {
      idleTimeout, requireMfa: mfaPolicy === 'required', sessionBackend: store.sessions,
    });
  }
  const keyFrom = async path => path ? (await readFile(path, 'utf8')).trim() : undefined;
  const gateways = {
    sms: createSmsGateway({ endpoint: process.env.AGENDA_SMS_ENDPOINT, key: await keyFrom(process.env.AGENDA_SMS_KEY_FILE) }),
    email: createEmailGateway({
      endpoint: process.env.AGENDA_EMAIL_ENDPOINT, key: await keyFrom(process.env.AGENDA_EMAIL_KEY_FILE),
      from: () => store.studio.profile.get().email,
    }),
  };
  const webhookSecret = await keyFrom(process.env.AGENDA_WEBHOOK_SECRET_FILE);
  const reminderSender = createReminderSender({
    ...gateways, publicOrigin, replyHint: Boolean(webhookSecret), studioName: () => store.studio.profile.get().name,
    timeZone: () => store.studio.settings.get().timeZone,
  });
  const hl7Sender = hl7Outbound ? createHl7Sender(hl7Outbound) : undefined;
  const server = createAgendaServer(store, { oidc, localAuth, publicOrigin, loopbackPort, reminderSender, hl7Sender, gateways, webhookSecret, backups: backups ?? undefined });
  const hl7Timer = hl7Sender && setInterval(() => {
    server.deliverHl7().catch(error => console.error('Coda HL7:', error.code ?? error.name));
  }, 15_000);
  const hl7Listener = hl7Inbound && createMllpListener({
    onMessage: server.receiveHl7,
    onError: error => console.error('Ascolto HL7:', error.code ?? error.message),
  });
  hl7Listener?.listen(hl7Inbound.port, hl7Inbound.host, () => {
    console.log('Interfaccia HL7 in ascolto (MLLP) su ' + hl7Inbound.host + ':' + hl7Inbound.port);
  });
  const stopCaptureDevices = startCaptureDevices(server.captures, captureDevices);
  let dispatch;
  const reminderTimer = reminderSender && setInterval(() => {
    // Con il registro degli accessi non disponibile anche gli invii automatici restano sospesi.
    if (dispatch || !server.auditAvailable()) return;
    dispatch = runCommunications(store, { reminderSender, gateways })
      .catch(error => console.error('Coda dei messaggi:', error.code ?? error.name))
      .finally(() => { dispatch = undefined; });
  }, 30_000);
  server.once('close', async () => {
    clearInterval(reminderTimer);
    clearInterval(hl7Timer);
    hl7Listener?.closeAll();
    await stopCaptureDevices();
    await dispatch;
    await server.hl7Pending()?.catch(() => {});
    store.close();
  });
  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.once(signal, () => server.close());
  }
  server.listen(port, bind, () => {
    const loopbackOrigin = 'http://' + bindAddress + ':' + (loopbackPort ?? server.address().port);
    console.log('OpenDental Web disponibile su ' + (publicOrigin ?? loopbackOrigin));
  });
}
