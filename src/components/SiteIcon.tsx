import { ReactNode, VFC, useState } from 'react'
import { SiDiscord, SiGithub, SiReddit, SiSteam, SiTwitch, SiYoutube } from 'react-icons/si'
import { FaGlobe } from 'react-icons/fa'

const brands: { [host: string]: ReactNode } = {
    'store.steampowered.com': <SiSteam color='#66c0f4' />, 'steamcommunity.com': <SiSteam color='#66c0f4' />,
    'youtube.com': <SiYoutube color='#ff334a' />, 'reddit.com': <SiReddit color='#ff5925' />, 'twitch.tv': <SiTwitch color='#aa70ff' />,
    'discord.com': <SiDiscord color='#7c86ff' />, 'github.com': <SiGithub />,
}

export const hostName = (url: string) => { try { return new URL(url).hostname.replace(/^www\./, '') } catch { return url } }

/** A site's own icon, once it has been visited */
export const SiteIcon: VFC<{ url: string, icon?: string }> = ({ url, icon }) => {
    const [failed, setFailed] = useState(false)
    const brand = brands[hostName(url)]
    if (brand) return <>{brand}</>
    if (icon && !failed) return <img src={icon} width={24} height={24} style={{ borderRadius: 4, objectFit: 'contain' }} onError={() => setFailed(true)} />
    return <FaGlobe />
}
