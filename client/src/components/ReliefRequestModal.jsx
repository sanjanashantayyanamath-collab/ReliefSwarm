import { useEffect, useState } from 'react';

const ITEM_OPTIONS = [
  ['water_kits', 'Water kits'],
  ['food_packets', 'Food packets'],
  ['medical_kits', 'Medical kits'],
  ['blankets', 'Blankets'],
  ['fuel_litres', 'Fuel litres'],
];
const URGENCIES = ['low', 'medium', 'high', 'critical'];

export default function ReliefRequestModal({
  regions,
  onClose,
  onSubmit,
}) {
  const [regionId, setRegionId] = useState(regions.find((region) => region?.id === 'R2')?.id ?? regions[0]?.id ?? '');
  const [urgency, setUrgency] = useState('high');
  const [items, setItems] = useState([{ item: 'water_kits', qty: '100' }]);
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    function handleKeyDown(event) {
      if (event.key === 'Escape' && !submitting) onClose();
    }
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onClose, submitting]);

  const usedItems = new Set(items.map((entry) => entry.item));
  const availableItems = ITEM_OPTIONS.filter(([item]) => !usedItems.has(item));

  function updateItem(index, key, value) {
    setItems((current) => current.map((entry, entryIndex) => (
      entryIndex === index ? { ...entry, [key]: value } : entry
    )));
  }

  async function handleSubmit(event) {
    event.preventDefault();
    setError('');

    if (!regionId) {
      setError('Choose a region before submitting the request.');
      return;
    }
    if (items.length === 0) {
      setError('Add at least one relief item.');
      return;
    }

    const parsedItems = items.map((item) => ({
      item: item.item,
      qty: Number(item.qty),
    }));
    if (parsedItems.some((item) => !Number.isInteger(item.qty) || item.qty <= 0)) {
      setError('Every quantity must be a positive whole number.');
      return;
    }

    setSubmitting(true);
    try {
      await onSubmit({ region_id: regionId, items: parsedItems, urgency });
    } catch (submitError) {
      setError(submitError instanceof Error ? submitError.message : 'The request could not be submitted.');
      setSubmitting(false);
    }
  }

  return (
    <div
      className="modal-backdrop"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !submitting) onClose();
      }}
    >
      <section
        className="modal-card"
        role="dialog"
        aria-modal="true"
        aria-labelledby="request-modal-title"
        aria-describedby="request-modal-description"
      >
        <div className="modal-heading">
          <div>
            <h2 id="request-modal-title">New relief request</h2>
            <p id="request-modal-description">Tell the agents what this region needs.</p>
          </div>
          <button
            className="icon-button"
            type="button"
            aria-label="Close request form"
            onClick={onClose}
            disabled={submitting}
          >
            ×
          </button>
        </div>

        <form className="request-form" onSubmit={handleSubmit}>
          <div className="form-field">
            <label htmlFor="request-region">Affected region</label>
            <select
              id="request-region"
              value={regionId}
              onChange={(event) => setRegionId(event.target.value)}
              disabled={regions.length === 0 || submitting}
              required
            >
              {regions.length === 0 && <option value="">No regions available</option>}
              {regions.map((region) => (
                <option key={region.id} value={region.id}>{region.name || region.id}</option>
              ))}
            </select>
          </div>

          <div className="form-field">
            <span className="form-section-label">Requested supplies</span>
            <div className="item-editor">
              {items.map((entry, index) => (
                <div className="item-editor-row" key={`${index}-${entry.item}`}>
                  <label className="sr-only" htmlFor={`request-item-${index}`}>Supply item</label>
                  <select
                    id={`request-item-${index}`}
                    value={entry.item}
                    onChange={(event) => updateItem(index, 'item', event.target.value)}
                    disabled={submitting}
                  >
                    {ITEM_OPTIONS.map(([item, label]) => (
                      <option
                        key={item}
                        value={item}
                        disabled={usedItems.has(item) && item !== entry.item}
                      >
                        {label}
                      </option>
                    ))}
                  </select>
                  <label className="sr-only" htmlFor={`request-qty-${index}`}>Quantity</label>
                  <input
                    id={`request-qty-${index}`}
                    type="number"
                    min="1"
                    step="1"
                    inputMode="numeric"
                    value={entry.qty}
                    onChange={(event) => updateItem(index, 'qty', event.target.value)}
                    disabled={submitting}
                    required
                  />
                  <button
                    className="remove-item"
                    type="button"
                    aria-label={`Remove ${entry.item.replaceAll('_', ' ')}`}
                    onClick={() => setItems((current) => current.filter((_, itemIndex) => itemIndex !== index))}
                    disabled={submitting}
                  >
                    ×
                  </button>
                </div>
              ))}
            </div>
            <button
              className="add-item"
              type="button"
              onClick={() => {
                const nextItem = availableItems[0]?.[0];
                if (nextItem) setItems((current) => [...current, { item: nextItem, qty: '100' }]);
              }}
              disabled={submitting || availableItems.length === 0}
            >
              + Add another item
            </button>
          </div>

          <div className="form-field">
            <label htmlFor="request-urgency">Urgency</label>
            <select
              id="request-urgency"
              value={urgency}
              onChange={(event) => setUrgency(event.target.value)}
              disabled={submitting}
            >
              {URGENCIES.map((value) => (
                <option key={value} value={value}>{value[0].toUpperCase() + value.slice(1)}</option>
              ))}
            </select>
          </div>

          {error && <p className="form-error" role="alert">{error}</p>}

          <div className="form-footer">
            <button className="action-button" type="button" onClick={onClose} disabled={submitting}>
              Cancel
            </button>
            <button className="action-button primary" type="submit" disabled={submitting || regions.length === 0}>
              {submitting ? 'Submitting…' : 'Submit request'}
            </button>
          </div>
        </form>
      </section>
    </div>
  );
}
