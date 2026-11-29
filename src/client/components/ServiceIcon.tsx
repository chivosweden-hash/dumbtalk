import type { ServiceId } from '../services/contracts';
import styles from './ServiceIcon.module.scss';

const assetByService: Record<ServiceId, string> = {
	signal: './services/signal.png',
	telegram: './services/telegram.png',
	whatsapp: './services/whatsapp.png',
	beeper: './services/beeper.svg',
};

const assetByNetwork: Record<string, string> = {
	discord: './services/discord.svg',
	googlemessages: './services/google-messages.svg',
	instagram: './services/instagram.svg',
	signal: './services/signal.png',
	snapchat: './services/snapchat.svg',
	telegram: './services/telegram.png',
	whatsapp: './services/whatsapp.png',
};

function normalizeNetwork(value?: string) {
	return String(value || '').toLowerCase().replace(/[ _-]+/g, '');
}

export function ServiceIcon({
	service,
	network,
	className = '',
}: {
	service: ServiceId;
	network?: string;
	className?: string;
}) {
	const asset =
		service === 'beeper'
			? assetByNetwork[normalizeNetwork(network)] || assetByService[service]
			: assetByService[service];

	return (
		<img
			class={`${styles.icon} ${className}`}
			src={asset}
			alt=""
			aria-hidden="true"
		/>
	);
}
