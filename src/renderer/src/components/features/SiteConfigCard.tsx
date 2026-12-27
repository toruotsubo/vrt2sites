import { Globe, Lock } from 'lucide-react'
import { t } from '@locales/index'
import type { SiteConfig } from '@shared/types'
import { Card, CardContent, CardHeader, CardTitle } from '@renderer/components/ui/card'
import { Checkbox } from '@renderer/components/ui/checkbox'
import { Input } from '@renderer/components/ui/input'
import { Label } from '@renderer/components/ui/label'

interface SiteConfigCardProps {
  idPrefix: 'siteA' | 'siteB'
  title: string
  urlPlaceholder: string
  value: SiteConfig
  disabled: boolean
  onChange: (next: SiteConfig) => void
}

export function SiteConfigCard({
  idPrefix,
  title,
  urlPlaceholder,
  value,
  disabled,
  onChange
}: SiteConfigCardProps) {
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-lg font-semibold">
          <Globe className="h-4 w-4 text-muted-foreground" />
          {title}
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="space-y-2">
          <Label htmlFor={`${idPrefix}-url`}>{t('site.urlLabel')}</Label>
          <Input
            id={`${idPrefix}-url`}
            type="url"
            placeholder={urlPlaceholder}
            value={value.url}
            disabled={disabled}
            onChange={(e) => onChange({ ...value, url: e.target.value })}
          />
        </div>

        <div className="flex items-center gap-2">
          <Checkbox
            id={`${idPrefix}-basic-auth`}
            checked={value.useBasicAuth}
            disabled={disabled}
            onCheckedChange={(checked) => {
              const enabled = checked === true
              onChange({
                ...value,
                useBasicAuth: enabled,
                ...(enabled ? {} : { password: '' })
              })
            }}
          />
          <Label
            htmlFor={`${idPrefix}-basic-auth`}
            className="flex cursor-pointer items-center gap-1.5 text-sm text-muted-foreground"
          >
            <Lock className="h-3.5 w-3.5" />
            {t('site.basicAuthLabel')}
          </Label>
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div className="space-y-2">
            <Label htmlFor={`${idPrefix}-username`}>{t('site.usernameLabel')}</Label>
            <Input
              id={`${idPrefix}-username`}
              type="text"
              autoComplete="off"
              value={value.username}
              disabled={disabled || !value.useBasicAuth}
              onChange={(e) => onChange({ ...value, username: e.target.value })}
            />
          </div>

          <div className="space-y-2">
            <Label htmlFor={`${idPrefix}-password`}>{t('site.passwordLabel')}</Label>
            <Input
              id={`${idPrefix}-password`}
              type="password"
              autoComplete="new-password"
              value={value.password}
              disabled={disabled || !value.useBasicAuth}
              onChange={(e) => onChange({ ...value, password: e.target.value })}
            />
          </div>
        </div>
      </CardContent>
    </Card>
  )
}
