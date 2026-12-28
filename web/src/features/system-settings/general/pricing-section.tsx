/*
Copyright (C) 2023-2026 QuantumNous

This program is free software: you can redistribute it and/or modify
it under the terms of the GNU Affero General Public License as
published by the Free Software Foundation, either version 3 of the
License, or (at your option) any later version.

This program is distributed in the hope that it will be useful,
but WITHOUT ANY WARRANTY; without even the implied warranty of
MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the
GNU Affero General Public License for more details.

You should have received a copy of the GNU Affero General Public License
along with this program. If not, see <https://www.gnu.org/licenses/>.

For commercial licensing, please contact support@quantumnous.com
*/
import { zodResolver } from '@hookform/resolvers/zod'
import { useMutation } from '@tanstack/react-query'
import type { Resolver } from 'react-hook-form'
import { useTranslation } from 'react-i18next'
import * as z from 'zod'

import { Button } from '@/components/ui/button'
import {
  Form,
  FormControl,
  FormDescription,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from '@/components/ui/form'
import { Input } from '@/components/ui/input'
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { api } from '@/lib/api'
import { requireServerSuccess } from '@/lib/server-error-message'
import { DEFAULT_CURRENCY_CONFIG } from '@/stores/system-config-store'

import { FormDirtyIndicator } from '../components/form-dirty-indicator'
import { FormNavigationGuard } from '../components/form-navigation-guard'
import {
  SettingsForm,
  SettingsSwitchContent,
  SettingsSwitchItem,
} from '../components/settings-form-layout'
import { SettingsPageFormActions } from '../components/settings-page-context'
import { SettingsSection } from '../components/settings-section'
import { useSettingsForm } from '../hooks/use-settings-form'
import { useUpdateOption } from '../hooks/use-update-option'
import { safeNumberFieldProps } from '../utils/numeric-field'
import {
  ExchangeRateSyncStatus,
  type ExchangeRateSyncStatusValue,
} from './exchange-rate-sync-status'

// Mirrors MinExchangeRateSyncIntervalHours / MaxExchangeRateSyncIntervalHours on the server.
const MIN_SYNC_INTERVAL_HOURS = 1
const MAX_SYNC_INTERVAL_HOURS = 168

const sitePricing = z.object({
  enabled: z.boolean(),
  anchor: z.string().regex(/^[A-Z]{3}$/),
  face: z.coerce.number().positive(),
  source: z.enum(['er', 'waffo']),
})
function parseSitePricing(raw?: string) {
  if (raw) {
    try {
      return sitePricing.parse(JSON.parse(raw))
    } catch {
      return undefined
    }
  }
  return { enabled: false, anchor: 'CNY', face: 1, source: 'er' as const }
}

type PreviewRow = {
  amount: number
  symbol: string
  price: string
  currency: string
  quota: number
  updated: number
  expires: number
  source: string
}

const createPricingSchema = (t: (key: string) => string) =>
  z
    .object({
      pancake: sitePricing.optional(),
      QuotaPerUnit: z.coerce.number().min(0, t('Value must be at least 0')),
      USDExchangeRate: z.coerce
        .number()
        .min(0.0001, t('Exchange rate must be greater than 0')),
      DisplayInCurrencyEnabled: z.boolean(),
      DisplayTokenStatEnabled: z.boolean(),
      general_setting: z.object({
        quota_display_type: z.enum(['USD', 'CNY', 'TOKENS', 'CUSTOM']),
        custom_currency_symbol: z.string().max(8).optional(),
        custom_currency_exchange_rate: z.coerce
          .number()
          .min(0.0001, t('Exchange rate must be greater than 0'))
          .optional(),
      }),
      exchange_rate_setting: z.object({
        auto_sync_enabled: z.boolean(),
        sync_interval_hours: z.coerce
          .number()
          .int(t('Sync interval must be between 1 and 168 hours'))
          .min(
            MIN_SYNC_INTERVAL_HOURS,
            t('Sync interval must be between 1 and 168 hours')
          )
          .max(
            MAX_SYNC_INTERVAL_HOURS,
            t('Sync interval must be between 1 and 168 hours')
          ),
      }),
    })
    .superRefine((data, ctx) => {
      const displayType = data.general_setting.quota_display_type

      if (displayType === 'CUSTOM') {
        if (!data.general_setting.custom_currency_symbol?.trim()) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['general_setting', 'custom_currency_symbol'],
            message: t('Custom currency symbol is required'),
          })
        }

        if (data.general_setting.custom_currency_exchange_rate == null) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['general_setting', 'custom_currency_exchange_rate'],
            message: t('Exchange rate is required'),
          })
        }
      }
    })

type PricingFormValues = z.infer<ReturnType<typeof createPricingSchema>>

type PricingSectionProps = {
  pancakePricing?: string
  productCurrency?: string
  defaultValues: PricingFormValues
  exchangeRateSyncStatus: ExchangeRateSyncStatusValue
}

export function PricingSection({
  defaultValues,
  pancakePricing,
  productCurrency = 'USD',
  exchangeRateSyncStatus,
}: PricingSectionProps) {
  const { t } = useTranslation()
  const updateOption = useUpdateOption()

  const preview = useMutation({
    mutationFn: async (draft: z.infer<typeof sitePricing>) => {
      const result = await api.post<{ success: boolean; data: PreviewRow[] }>(
        '/api/option/pancake/preview',
        draft
      )
      return requireServerSuccess(result.data).data
    },
  })
  const pricingSchema = createPricingSchema(t)

  const { form, handleSubmit, handleReset, isDirty, isSubmitting } =
    useSettingsForm<PricingFormValues>({
      resolver: zodResolver(pricingSchema) as Resolver<
        PricingFormValues,
        unknown,
        PricingFormValues
      >,
      defaultValues: {
        ...defaultValues,
        pancake: parseSitePricing(pancakePricing),
      },
      onSubmit: async (data, changedFields) => {
        for (const [key, value] of Object.entries(changedFields)) {
          if (key.startsWith('pancake.')) continue
          if (value === undefined || value === null) continue
          if (typeof value === 'object') continue

          let serialized: string | boolean = value as string | boolean

          if (typeof value === 'boolean') {
            serialized = String(value)
          } else if (typeof value === 'number') {
            serialized = Number.isFinite(value) ? String(value) : '0'
          }

          await updateOption.mutateAsync({
            key,
            value: serialized,
          })
        }
        if (
          data.pancake &&
          Object.keys(changedFields).some((key) => key.startsWith('pancake.'))
        ) {
          await updateOption.mutateAsync({
            key: 'PancakeTopupPricing',
            value: JSON.stringify(data.pancake),
          })
        }
      },
    })
  const pricing = form.watch('pancake')
  const symbol = form.watch('general_setting.custom_currency_symbol')

  const displayType = form.watch('general_setting.quota_display_type') ?? 'USD'
  const displayInCurrencyEnabled = form.watch('DisplayInCurrencyEnabled')
  const autoSyncEnabled = form.watch('exchange_rate_setting.auto_sync_enabled')
  const showTokensOnlyOption = displayType === 'TOKENS'
  const showQuotaPerUnit =
    displayType === 'TOKENS' ||
    defaultValues.QuotaPerUnit !== DEFAULT_CURRENCY_CONFIG.quotaPerUnit
  const showDisplayInCurrencyOption = displayInCurrencyEnabled === false

  return (
    <>
      <FormNavigationGuard when={isDirty} />

      <SettingsSection title={t('Pricing & Display')}>
        <Form {...form}>
          <SettingsForm onSubmit={handleSubmit}>
            <SettingsPageFormActions
              onSave={handleSubmit}
              onReset={handleReset}
              isSaving={updateOption.isPending || isSubmitting}
              isResetDisabled={!isDirty}
            />
            <FormDirtyIndicator isDirty={isDirty} />
            {showQuotaPerUnit && (
              <FormField
                control={form.control}
                name='QuotaPerUnit'
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>{t('Quota Per Unit')}</FormLabel>
                    <FormControl>
                      <Input
                        type='number'
                        step='0.01'
                        value={field.value as number}
                        disabled
                        name={field.name}
                        onBlur={field.onBlur}
                        ref={field.ref}
                      />
                    </FormControl>
                    <FormDescription>
                      {t('Ledger quota per base unit')}
                    </FormDescription>
                    <FormMessage />
                  </FormItem>
                )}
              />
            )}

            <FormField
              control={form.control}
              name='general_setting.quota_display_type'
              render={({ field }) => (
                <FormItem>
                  <FormLabel>{t('Display Mode')}</FormLabel>
                  <Select
                    items={[
                      { value: 'USD', label: t('USD') },
                      { value: 'CNY', label: t('CNY') },
                      { value: 'CUSTOM', label: t('Custom Currency') },
                      { value: 'TOKENS', label: t('Tokens Only') },
                    ]}
                    value={field.value}
                    onValueChange={field.onChange}
                  >
                    <FormControl>
                      <SelectTrigger>
                        <SelectValue placeholder={t('Select display mode')} />
                      </SelectTrigger>
                    </FormControl>
                    <SelectContent alignItemWithTrigger={false}>
                      <SelectGroup>
                        <SelectItem value='USD'>{t('USD')}</SelectItem>
                        <SelectItem value='CNY'>{t('CNY')}</SelectItem>
                        <SelectItem value='CUSTOM'>
                          {t('Custom Currency')}
                        </SelectItem>
                        {showTokensOnlyOption && (
                          <SelectItem value='TOKENS'>
                            {t('Tokens Only')}
                          </SelectItem>
                        )}
                      </SelectGroup>
                    </SelectContent>
                  </Select>
                  <FormDescription>
                    {t('Choose how quota values are shown to users')}
                  </FormDescription>
                  <FormMessage />
                </FormItem>
              )}
            />

            {displayType !== 'TOKENS' && (
              <FormField
                control={form.control}
                name='USDExchangeRate'
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>
                      {displayType === 'CNY'
                        ? t('CNY per USD')
                        : t('USD Exchange Rate')}
                    </FormLabel>
                    <FormControl>
                      <Input
                        type='number'
                        step='0.01'
                        {...safeNumberFieldProps(field)}
                      />
                    </FormControl>
                    <FormDescription>
                      {t(
                        'CNY per USD for legacy pricing. Pancake site currency top-ups use a separate quote.'
                      )}
                    </FormDescription>
                    <FormMessage />
                  </FormItem>
                )}
              />
            )}

            {displayType !== 'TOKENS' && (
              <>
                <FormField
                  control={form.control}
                  name='exchange_rate_setting.auto_sync_enabled'
                  render={({ field }) => (
                    <SettingsSwitchItem>
                      <SettingsSwitchContent>
                        <FormLabel>
                          {t('Automatically sync USD exchange rate')}
                        </FormLabel>
                        <FormDescription>
                          {t(
                            'Fetch 1 USD in CNY from open.er-api.com on a schedule. Each successful sync overwrites the USD exchange rate.'
                          )}
                        </FormDescription>
                      </SettingsSwitchContent>
                      <FormControl>
                        <Switch
                          checked={field.value}
                          onCheckedChange={field.onChange}
                        />
                      </FormControl>
                    </SettingsSwitchItem>
                  )}
                />

                {autoSyncEnabled && (
                  <FormField
                    control={form.control}
                    name='exchange_rate_setting.sync_interval_hours'
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel>{t('Sync interval (hours)')}</FormLabel>
                        <FormControl>
                          <Input
                            type='number'
                            step='1'
                            min={MIN_SYNC_INTERVAL_HOURS}
                            max={MAX_SYNC_INTERVAL_HOURS}
                            {...safeNumberFieldProps(field)}
                          />
                        </FormControl>
                        <FormMessage />
                      </FormItem>
                    )}
                  />
                )}

                <div className='space-y-1'>
                  <ExchangeRateSyncStatus
                    status={exchangeRateSyncStatus}
                    disabled={isDirty}
                  />
                  {isDirty && (
                    <p className='text-muted-foreground text-sm'>
                      {t('Save or discard your changes before syncing.')}
                    </p>
                  )}
                </div>
              </>
            )}

            {displayType === 'CUSTOM' && (
              <div className='grid gap-4 sm:grid-cols-2'>
                <FormField
                  control={form.control}
                  name='general_setting.custom_currency_symbol'
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>{t('Custom Currency Symbol')}</FormLabel>
                      <FormControl>
                        <Input
                          type='text'
                          value={field.value ?? ''}
                          onChange={field.onChange}
                          name={field.name}
                          onBlur={field.onBlur}
                          ref={field.ref}
                          maxLength={8}
                          placeholder={t('e.g. ¥ or HK$')}
                        />
                      </FormControl>
                      <FormDescription>
                        {t('Prefix used when displaying prices')}
                      </FormDescription>
                      <FormMessage />
                    </FormItem>
                  )}
                />
                <FormField
                  control={form.control}
                  name='general_setting.custom_currency_exchange_rate'
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>
                        {pricing?.enabled
                          ? t('Site units per ledger unit')
                          : t('Units per USD')}
                      </FormLabel>
                      <FormControl>
                        <Input
                          type='number'
                          step='0.01'
                          value={field.value ?? ''}
                          onChange={(e) =>
                            field.onChange(
                              e.target.value === ''
                                ? undefined
                                : e.target.valueAsNumber
                            )
                          }
                          name={field.name}
                          onBlur={field.onBlur}
                          ref={field.ref}
                          disabled={pricing?.enabled}
                          placeholder={t('e.g. 8 means 1 USD = 8 units')}
                        />
                      </FormControl>
                      <FormDescription>
                        {t(
                          'Changing this ratio changes the displayed value of all existing balances.'
                        )}
                      </FormDescription>
                      <FormMessage />
                    </FormItem>
                  )}
                />
              </div>
            )}

            {pricing ? (
              <div className='space-y-4'>
                <FormField
                  control={form.control}
                  name='pancake.enabled'
                  render={({ field }) => (
                    <SettingsSwitchItem>
                      <SettingsSwitchContent>
                        <FormLabel>
                          {t('Pancake site currency top-ups')}
                        </FormLabel>
                        <FormDescription>
                          {t(
                            'The face value sets the purchase price. Exchange rates do not change credited units.'
                          )}
                        </FormDescription>
                      </SettingsSwitchContent>
                      <FormControl>
                        <Switch
                          checked={field.value}
                          onCheckedChange={field.onChange}
                        />
                      </FormControl>
                    </SettingsSwitchItem>
                  )}
                />
                {pricing.enabled && (
                  <>
                    <div className='grid gap-4 sm:grid-cols-3'>
                      <FormField
                        control={form.control}
                        name='pancake.anchor'
                        render={({ field }) => (
                          <FormItem>
                            <FormLabel>{t('Anchor currency')}</FormLabel>
                            <FormControl>
                              <Input
                                {...field}
                                maxLength={3}
                                onChange={(event) =>
                                  field.onChange(
                                    event.target.value.toUpperCase()
                                  )
                                }
                              />
                            </FormControl>
                            <FormMessage />
                          </FormItem>
                        )}
                      />
                      <FormField
                        control={form.control}
                        name='pancake.face'
                        render={({ field }) => (
                          <FormItem>
                            <FormLabel>{t('Anchor value per unit')}</FormLabel>
                            <FormControl>
                              <Input
                                type='number'
                                step='any'
                                {...safeNumberFieldProps(field)}
                              />
                            </FormControl>
                            <FormMessage />
                          </FormItem>
                        )}
                      />
                      <FormField
                        control={form.control}
                        name='pancake.source'
                        render={({ field }) => (
                          <FormItem>
                            <FormLabel>{t('Top-up exchange source')}</FormLabel>
                            <Select
                              items={[
                                { value: 'er', label: 'ER' },
                                { value: 'waffo', label: 'Waffo' },
                              ]}
                              value={field.value}
                              onValueChange={field.onChange}
                            >
                              <FormControl>
                                <SelectTrigger>
                                  <SelectValue />
                                </SelectTrigger>
                              </FormControl>
                              <SelectContent>
                                <SelectGroup>
                                  <SelectItem value='er'>ER</SelectItem>
                                  <SelectItem
                                    disabled={
                                      pricing.anchor !== productCurrency
                                    }
                                    value='waffo'
                                  >
                                    Waffo
                                  </SelectItem>
                                </SelectGroup>
                              </SelectContent>
                            </Select>
                            <FormMessage />
                          </FormItem>
                        )}
                      />
                    </div>
                    <p className='text-sm'>
                      1 {symbol} = {pricing.face} {pricing.anchor} ·{' '}
                      {t('Product currency')} {productCurrency}
                    </p>
                    <p className='text-muted-foreground text-sm'>
                      {t(
                        'Waffo requires the product currency to match the anchor currency'
                      )}{' '}
                      ·{' '}
                      <a
                        className='underline'
                        href='https://www.exchangerate-api.com/'
                        target='_blank'
                        rel='noreferrer'
                      >
                        ExchangeRate-API
                      </a>
                    </p>
                    <Button
                      type='button'
                      variant='outline'
                      disabled={preview.isPending}
                      onClick={() => preview.mutate({ ...pricing })}
                    >
                      {t('Preview prices')}
                    </Button>
                    {JSON.stringify(preview.variables) ===
                      JSON.stringify(pricing) && (
                      <>
                        {preview.isError && (
                          <p role='alert'>{t('Quote unavailable')}</p>
                        )}
                        {preview.data?.length ? (
                          <div className='space-y-1 text-sm'>
                            <p>
                              {t('Default group')} · {preview.data[0].source}{' '}
                              {preview.data[0].updated
                                ? new Date(
                                    preview.data[0].updated * 1000
                                  ).toLocaleString()
                                : null}
                            </p>
                            {preview.data.map((row) => (
                              <p key={row.amount}>
                                {row.amount} {row.symbol} · {row.quota} quota ·{' '}
                                {row.price} {row.currency}
                              </p>
                            ))}
                            {preview.data[0].expires && (
                              <p>
                                {t('Quote expires at {{time}}', {
                                  time: new Date(
                                    preview.data[0].expires * 1000
                                  ).toLocaleTimeString(),
                                })}
                              </p>
                            )}
                          </div>
                        ) : null}
                      </>
                    )}
                  </>
                )}
              </div>
            ) : (
              <p role='alert'>{t('Invalid parameters')}</p>
            )}
            {showDisplayInCurrencyOption && (
              <FormField
                control={form.control}
                name='DisplayInCurrencyEnabled'
                render={({ field }) => (
                  <SettingsSwitchItem>
                    <SettingsSwitchContent>
                      <FormLabel>{t('Display in Currency')}</FormLabel>
                      <FormDescription>
                        {displayType === 'TOKENS'
                          ? t(
                              'Tokens-only mode will show raw quota values regardless of this toggle.'
                            )
                          : t('Show prices in currency instead of quota.')}
                      </FormDescription>
                    </SettingsSwitchContent>
                    <FormControl>
                      <Switch
                        checked={field.value}
                        onCheckedChange={field.onChange}
                      />
                    </FormControl>
                  </SettingsSwitchItem>
                )}
              />
            )}

            <FormField
              control={form.control}
              name='DisplayTokenStatEnabled'
              render={({ field }) => (
                <SettingsSwitchItem>
                  <SettingsSwitchContent>
                    <FormLabel>{t('Display Token Statistics')}</FormLabel>
                    <FormDescription>
                      {t('Show token usage statistics in the UI')}
                    </FormDescription>
                  </SettingsSwitchContent>
                  <FormControl>
                    <Switch
                      checked={field.value}
                      onCheckedChange={field.onChange}
                    />
                  </FormControl>
                </SettingsSwitchItem>
              )}
            />
          </SettingsForm>
        </Form>
      </SettingsSection>
    </>
  )
}
