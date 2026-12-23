(function (root) {
    'use strict';

    function dateLabel(value) {
        if (!value) return '';

        const time = Date.parse(value);

        return Number.isFinite(time)
            ? new Date(time).toISOString().slice(0, 10)
            : '';
    }

    function fromRecord(record, fallbackKey) {
        const archive = record.archive || record;
        const data = archive.data || {};
        const metadata = archive.metadata || {};

        const name = data.lab_id || data.name || metadata.entry_name;
        if (!name || !Object.keys(data).length) return null;

        const entryId = record.entry_id || metadata.entry_id;

        return {
            key: entryId ? 'entry:' + entryId : 'temporary:' + fallbackKey,
            name: String(name),
            data,
            deliveryDate: dateLabel(data.delivery_date),
            createdDate: dateLabel(
                metadata.entry_create_time ||
                record.entry_create_time ||
                record.metadata?.entry_create_time
            )
        };
    }

    function searchableText(ref) {
        const data = ref.data || {};

        const materials = (data.components || []).map(
            component => component.pure_substance?.molecular_formula || ''
        );

        return [
            ref.name,
            data.name,
            data.supplier,
            data.supplier_id,
            data.crystal_id,
            data.charge_id,
            ...materials,
            ref.deliveryDate,
            ref.createdDate
        ].filter(Boolean).join(' ').toLowerCase();
    }

    function compareDates(a, b, field, newest) {
        const first = a[field];
        const second = b[field];

        // Unknown dates remain last in both sorting directions.
        if (!first && !second) return 0;
        if (!first) return 1;
        if (!second) return -1;

        return newest
            ? second.localeCompare(first)
            : first.localeCompare(second);
    }

    function filterAndSort(references, search, sort) {
        const terms = String(search || '').trim().toLowerCase()
            .split(/\s+/).filter(Boolean);

        const matches = references.filter(ref => {
            const text = searchableText(ref);
            return terms.every(term => text.includes(term));
        });

        const compareNames = (a, b) => a.name.localeCompare(
            b.name,
            undefined,
            {numeric: true, sensitivity: 'base'}
        );

        return matches.sort((a, b) => {
            if (sort === 'za') return compareNames(b, a);

            if (sort === 'delivery-new') {
                return compareDates(a, b, 'deliveryDate', true)
                    || compareNames(a, b);
            }

            if (sort === 'delivery-old') {
                return compareDates(a, b, 'deliveryDate', false)
                    || compareNames(a, b);
            }

            if (sort === 'created-new') {
                return compareDates(a, b, 'createdDate', true)
                    || compareNames(a, b);
            }

            if (sort === 'created-old') {
                return compareDates(a, b, 'createdDate', false)
                    || compareNames(a, b);
            }

            return compareNames(a, b);
        });
    }

    function label(ref) {
        return [
            ref.name,
            ref.deliveryDate ? 'Delivered: ' + ref.deliveryDate : '',
            ref.createdDate ? 'Created: ' + ref.createdDate : ''
        ].filter(Boolean).join(' · ');
    }

    const api = {fromRecord, filterAndSort, label};

    root.PdiIntakeReferenceCatalog = api;

    if (typeof module !== 'undefined' && module.exports) {
        module.exports = api;
    }
})(typeof window !== 'undefined' ? window : globalThis);
