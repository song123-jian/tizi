import logo from '../../../../../resources/icon.png'

export default function MihomoIcon({ className }: { className?: string }): React.JSX.Element {
  return <img src={logo} alt="" aria-hidden="true" draggable={false} className={className} />
}
