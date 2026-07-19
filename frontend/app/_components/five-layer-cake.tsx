const layers = [
  { name: "APPLICATIONS", detail: "Products people use", className: "applications" },
  { name: "MODELS", detail: "Intelligence engines", className: "models" },
  {
    name: "INFRASTRUCTURE",
    detail: "Compute and data systems",
    className: "infrastructure",
  },
  { name: "CHIPS", detail: "Accelerated hardware", className: "chips" },
  { name: "ENERGY", detail: "Powering the stack", className: "energy" },
] as const;

export function FiveLayerCake() {
  return (
    <figure className="cake-figure" aria-labelledby="cake-figure-title">
      <div className="cake-figure__halo" aria-hidden="true" />
      <div className="cake-figure__axis" aria-hidden="true">
        <span>Demand</span>
        <span>Foundation</span>
      </div>
      <ol className="cake-stack">
        {layers.map((layer, index) => (
          <li
            className={`cake-layer cake-layer--${layer.className}`}
            key={layer.name}
          >
            <span className="cake-layer__number">
              {String(layers.length - index).padStart(2, "0")}
            </span>
            <span className="cake-layer__copy">
              <strong>{layer.name}</strong>
              <small>{layer.detail}</small>
            </span>
            <span className="cake-layer__signal" aria-hidden="true" />
          </li>
        ))}
      </ol>
      <figcaption id="cake-figure-title">
        Five connected layers. One rules-based index.
      </figcaption>
    </figure>
  );
}
