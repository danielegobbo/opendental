// Report giornalieri e controlli (Daily del desktop).
import { column, keepsProvider, providerFilter, providerName, sumOf } from './list-helpers.mjs';

export const dailyLists = [
  {
    id: 'adjustments', label: 'Rettifiche', production: 'own', permissions: ['patients:read'],
    note: 'Rettifiche del periodo, con il segno che hanno sul saldo: quelle a credito sono negative. Storni e trasferimenti nel nucleo sono esclusi.',
    filters: ctx => [
      { key: 'kind', label: 'Tipo di rettifica', kind: 'select', options: [{ value: '', label: 'Tutti i tipi' }, { value: 'none', label: 'Senza tipo' },
        ...ctx.definitions('adjustment-type').map(({ id, name }) => ({ value: id, label: name, literal: true }))] },
      providerFilter(ctx),
    ],
    run(ctx, { kind, providers }) {
      const types = new Map(ctx.definitions('adjustment-type').map(({ id, name }) => [id, name]));
      const rows = ctx.facts(keepsProvider(ctx, providers)).filter(item => item.adjustmentCents && (!kind || (kind === 'none' ? !item.adjustmentType : item.adjustmentType === kind)))
        .map(item => ({ date: item.date, patientId: item.patientId, patient: item.patient, kind: types.get(item.adjustmentType) ?? item.adjustmentType ?? '', label: item.label,
          provider: providerName(ctx, item.provider), note: item.note ?? '', amountCents: item.adjustmentCents }));
      return { columns: [column('date', 'Data', 'date'), column('patient', 'Paziente'), column('kind', 'Tipo di rettifica'), column('label', 'Descrizione'), column('provider', 'Operatore'),
        column('note', 'Motivazione'), column('amountCents', 'Importo', 'cents')], rows, totals: sumOf(rows, 'amountCents') };
    },
  },
];
