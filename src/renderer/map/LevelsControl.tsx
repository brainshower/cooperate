import type { Levels } from './presentation'
import { HeaderSegmented } from '../panelHeader/HeaderSegmented'
import { useT } from '../i18n'
export default function LevelsControl({ value, onChange }: { value: Levels; onChange: (value: Levels) => void }) {
  const t = useT()
  return <HeaderSegmented label={t('boards:map.levels.label')} caption={t('boards:map.levels.caption')} value={value} options={([1, 2, 3] as const).map(level => ({ value: level, label: String(level) }))} onChange={onChange} />
}
