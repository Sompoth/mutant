import { isSpecies } from '@mutant-io/game-config'
import type { ObserverView } from '@mutant-io/shared'
import { anatomy, type Morphology } from '../../rendering/atlas-layout'
function Specimen({ kind, x, y, r }: { kind: Morphology; x: number; y: number; r: number }) {
  const shape = anatomy[kind],
    scale = r / shape.radius
  const atlas = ['protoform', 'vesicle', 'phage', 'spiky'].includes(kind)
    ? 'specimens'
    : 'evolutions'
  return (
    <g className="observer-organism" style={{ transform: 'translate(' + x + 'px,' + y + 'px)' }}>
      <svg
        x={-shape.centerX * scale}
        y={-shape.centerY * scale}
        width={512 * scale}
        height={512 * scale}
        viewBox={[shape.slot * 512, 0, 512, 512].join(' ')}
      >
        <image href={'/biome/' + atlas + '.webp'} width="1536" height="512" />
      </svg>
    </g>
  )
}
export function ObserverScene({ frame }: { frame: ObserverView }) {
  return (
    <>
      <rect width={frame.size} height={frame.size} fill="#132a2d" />
      {frame.field.map((d) =>
        d.kind === 'hazard' ? (
          <Specimen key={d.id} kind="phage" x={d.x} y={d.y} r={d.r} />
        ) : (
          <circle
            key={d.id}
            cx={d.x}
            cy={d.y}
            r={d.r}
            fill={d.kind === 'pellet' ? '#e8bd72' : '#9dcbbb'}
          />
        ),
      )}
      {frame.cells.map((c) => (
        <Specimen
          key={c.id}
          x={c.x}
          y={c.y}
          r={c.r}
          kind={isSpecies(c.species) ? c.species : 'vesicle'}
        />
      ))}
    </>
  )
}
