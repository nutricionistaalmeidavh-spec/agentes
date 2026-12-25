'use strict';
const path=require('node:path');
const { randomUUID }=require('node:crypto');
const { openDatabase,withTransaction }=require('./database/sqlite-database');
const { runMigrations }=require('./database/migrations');
const { runReleaseMigrations }=require('./database/release-migrations');
const { runVerticalMigrations }=require('./database/vertical-migrations');
const { runHardwareMigrations }=require('./database/hardware-migrations');
const { runSaleObservationMigrations }=require('./database/sale-observation-migrations');
const { runKitComboMigrations }=require('./database/kit-combo-migrations');
const { runEnterpriseDepthMigrations }=require('./database/enterprise-depth-migrations');
const { runWholesaleMigrations }=require('./database/wholesale-migrations');
const { runRestaurantRoutingMigrations }=require('./database/restaurant-routing-migrations');
const { runSalesEnhancementMigrations }=require('./database/sales-enhancement-migrations');
const { runCommercialMediaMigrations }=require('./database/commercial-media-migrations');
const { runAccountIdentityMigrations }=require('./database/account-identity-migrations');
const { runIntegrityMigrations }=require('./database/integrity-migrations');
const { runRestaurantFlowMigrations }=require('./database/restaurant-flow-migrations');
const { runAccessProfileMigrations }=require('./database/access-profile-migrations');
const { runDeviceAccessMigrations }=require('./database/device-access-migrations');
const { runAccessCapabilityMigrations }=require('./database/access-capability-migrations');
const { runFoodOrderMigrations }=require('./database/food-order-migrations');
const { runProductionOperationsMigrations }=require('./database/production-operations-migrations');
const { runDeploymentCapabilityMigrations }=require('./database/deployment-capability-migrations');
const { runCanonicalAccessMigrations,runCashierDefaultCommandsMigration,runComandaWorkflowMigrations,runCashierCancelProfileMigration }=require('./database/canonical-access-migrations');
const { runCustomerOrderingMigrations }=require('./database/customer-ordering-migrations');
const { runPizzeriaCanonicalMigrations }=require('./database/pizzeria-canonical-migrations');
const { runCashManagementMigrations }=require('./database/cash-management-migrations');
const { SqliteOutboxStore }=require('./database/outbox-store');
const { SqliteEffectStore }=require('./database/effect-store');
const { DomainEventBus }=require('./domain-event-bus');
const { DomainEventDispatcher }=require('./domain-event-dispatcher');
const { createCatalogService }=require('../domains/catalog/catalog-service');
const { createCatalogManagementService }=require('../../server/catalog-management-service');
const { createAccountService }=require('./account/account-service');
const { createProductPhotoService }=require('../domains/catalog/product-photo-service');
const { createCatalogCustomizationService }=require('../domains/catalog/catalog-customization-service');
const { createConfiguredItemPricingService }=require('../domains/catalog/configured-item-pricing-service');
const { createKitComboService }=require('../domains/catalog/kit-combo-service');
const { createInventoryService }=require('../domains/inventory/inventory-service');
const { createInventoryLogisticsService }=require('../domains/inventory-logistics/inventory-logistics-service');
const { createRecipeService }=require('../domains/inventory/recipe-service');
const { expandStockItems }=require('../domains/inventory/item-stock-expander');
const { registerInventoryEffects }=require('../domains/inventory/inventory-effects');
const { createSaleService }=require('../domains/sales/sale-service');
const { createPaymentIntentService }=require('../domains/payments/payment-intent-service');
const { createLocalTefProvider }=require('../domains/payments/tef-local-provider');
const { createPayGoControlPayProvider }=require('../domains/payments/paygo-controlpay-provider');
const { createAvailabilitySaleService }=require('../domains/sales/availability-sale-service');
const { createCommissionService }=require('../domains/sales/commission-service');
const { createPromotionSaleService }=require('../domains/sales/promotion-sale-service');
const { createCommercialPricingService }=require('../domains/sales/commercial-pricing-service');
const { createSalesOrderService }=require('../domains/orders/sales-order-service');
const { createWholesaleService }=require('../domains/wholesale/wholesale-service');
const { createCashService }=require('../domains/cash/cash-service');
const { registerCashEffects }=require('../domains/cash/cash-effects');
const { createReturnService }=require('../domains/returns/return-service');
const { registerReturnEffects }=require('../domains/returns/return-effects');
const { createFinanceService }=require('../domains/finance/finance-service');
const { createProcurementService }=require('../domains/procurement/procurement-service');
const { createReportingService }=require('../domains/reports/historical-reporting-service');
const { createPrintService }=require('../domains/printing/print-service');
const { registerPrintEffects }=require('../domains/printing/print-effects');
const { createNonFiscalPrintService }=require('../domains/printing/non-fiscal-service');
const { registerNonFiscalEffects }=require('../domains/printing/non-fiscal-effects');
const { createRestaurantService }=require('../domains/restaurant/restaurant-service');
const { createConfiguredRestaurantService }=require('../domains/restaurant/restaurant-configured-service');
const { createRestaurantSettlementService }=require('../domains/restaurant/restaurant-settlement-service');
const { createKitchenService }=require('../domains/restaurant/kitchen-service');
const { createMobileDeviceService }=require('../domains/restaurant/mobile-device-service');
const { createRestaurantReportingService }=require('../domains/restaurant/restaurant-reporting-service');
const { createPublicOrderingService }=require('../domains/restaurant/public-ordering');
const { registerRestaurantEffects }=require('../domains/restaurant/restaurant-effects');
const { createPizzeriaService }=require('../domains/pizzeria/pizzeria-service');
const { createDeliveryService }=require('../domains/delivery/delivery-service');
const { createFastFoodService }=require('../domains/fast-food/fast-food-service');
const { createMarketBakeryService }=require('../domains/market-bakery/market-bakery-service');
const { createRetailService }=require('../domains/retail/retail-service');
const { registerRetailEffects }=require('../domains/retail/retail-effects');
const { createTerminalRegistry }=require('../../server/lan/terminal-registry');
const { createMutationCoordinator }=require('../../server/lan/mutation-coordinator');
const { createBackupService }=require('./backup/backup-service');
const { createSettingsService }=require('./settings/settings-service');
const { createModuleService }=require('./modules/module-service');
const { createOnboardingService }=require('./onboarding/onboarding-service');
const { createMobileAccessService }=require('./mobile-access/mobile-access-service');
const { createHardwareCompatibilityService }=require('./hardware/hardware-compatibility-service');
const { createImportService }=require('./import/import-service');
const { createSystemLogger }=require('./observability/system-logger');
const { createSystemHealth }=require('./observability/system-health');
const { createDiagnosticPackage }=require('./observability/diagnostic-package');
const { createPilotService }=require('./pilot/pilot-service');
const { createAuthorizationService }=require('./auth/authorization-service');
const { permissionsForPublicResource }=require('./auth/public-resource-access');
const { createProfileService,createProfilePermissionResolver }=require('./auth/profile-service');
const { createDeviceAccessService,deviceResourcePolicy }=require('./auth/device-access-service');
const { createAccessSecurityService }=require('./auth/access-security-service');

function createPdvRuntime({
  dbPath=':memory:',now=()=>new Date().toISOString(),idFactory=p=>`${p}-${randomUUID()}`,
  receiptOptions={},serverVersion='1.0.0',minimumTerminalVersion='1.0.0',capabilities,
  backupDir=null,backupRetention=30,diagnosticsDir=null,productPhotoDir=null,logRetention=5000,appVersion=serverVersion,readScale=null,
  installationId='local',accountEndpoint='',requireCommercialActivation=false,accountFetchImpl=globalThis.fetch,
  paymentOptions={}
}={}){
  const db=openDatabase(dbPath);runMigrations(db,now);runReleaseMigrations(db,now);runVerticalMigrations(db,now);runHardwareMigrations(db,now);runSaleObservationMigrations(db,now);runRestaurantRoutingMigrations(db,now);runKitComboMigrations(db,now);runEnterpriseDepthMigrations(db,now);runWholesaleMigrations(db,now);
  const outbox=new SqliteOutboxStore(db);const effectStore=new SqliteEffectStore(db);const bus=new DomainEventBus();
  runSalesEnhancementMigrations(db,now);runCommercialMediaMigrations(db,now);runIntegrityMigrations(db,now);runRestaurantFlowMigrations(db,now);runAccountIdentityMigrations(db,now);runAccessProfileMigrations(db,now);runDeviceAccessMigrations(db,now);runAccessCapabilityMigrations(db,now);runProductionOperationsMigrations(db,now);runDeploymentCapabilityMigrations(db,now);runFoodOrderMigrations(db,now);runCanonicalAccessMigrations(db,now);runCustomerOrderingMigrations(db,now);runPizzeriaCanonicalMigrations(db,now);runCashManagementMigrations(db,now);runCashierDefaultCommandsMigration(db,now);runComandaWorkflowMigrations(db,now);runCashierCancelProfileMigration(db,now);
  let deviceAccess=null;
  const profilePermissionResolver=createProfilePermissionResolver({db});
  const resolvePermissions=principal=>{
    if(principal?.kind==='human')return profilePermissionResolver(principal);
    if(principal?.kind==='device'&&deviceAccess)return deviceAccess.permissionsForPrincipal(principal);
    if(principal?.kind==='public-resource')return permissionsForPublicResource(principal);
    return[];
  };
  const authorization=createAuthorizationService({resolvePermissions,resourcePolicy:deviceResourcePolicy});
  const settings=createSettingsService({db,authorization,now});
  const modules=createModuleService({db,settings,authorization,now});
  const onboarding=createOnboardingService({db,modules,authorization,now});const mobileAccess=createMobileAccessService();const hardwareCompatibility=createHardwareCompatibilityService({db,authorization,now,idFactory});
  const catalog=createCatalogService({db,now,idFactory});
  const account=createAccountService({db,installationId,endpoint:accountEndpoint,requireCommercialActivation,fetchImpl:accountFetchImpl,countUsers:()=>catalog.countUsers(),now});
  const profiles=createProfileService({db,authorization,account,now,idFactory});
  const accessSecurity=createAccessSecurityService({db,now});
  Object.assign(catalog,createCatalogManagementService({db,catalog,account,authorization,profiles,now}));
  const resolvedProductPhotoDir=dbPath!==':memory:'?(productPhotoDir||path.join(path.dirname(dbPath),'product-photos')):productPhotoDir;
  const productPhotos=createProductPhotoService({db,storageDir:resolvedProductPhotoDir,now});productPhotos.cleanupExpired();
  const catalogCustomization=createCatalogCustomizationService({db,now,idFactory});
  const inventory=createInventoryService({db,now,idFactory});
  const logistics=createInventoryLogisticsService({db,inventory,authorization,now,idFactory});
  const recipes=createRecipeService({db,now,idFactory});const kitsCombos=createKitComboService({db,catalog,recipes,now,idFactory});
  const cash=createCashService({db,outbox,now,idFactory});const commissions=createCommissionService({db,authorization,now,idFactory});const commercialPricing=createCommercialPricingService({db,modules,authorization,now,idFactory});
  const resolveStockRequirements=items=>expandStockItems(items,recipes);
  const coreSales=createSaleService({db,outbox,authorization,now,idFactory,stockRequirementsResolver:resolveStockRequirements,commissionService:commissions,cashSessionResolver:terminalId=>cash.getOpenSession(terminalId)});
  const configuredStaticPix=()=>settings.get('payments.pix.static',{defaultValue:null})||paymentOptions.pixStatic||(process.env.PDV_PIX_KEY?{
    key:process.env.PDV_PIX_KEY,merchantName:process.env.PDV_PIX_MERCHANT_NAME,merchantCity:process.env.PDV_PIX_CITY
  }:null);
  const tefProvider=Object.prototype.hasOwnProperty.call(paymentOptions,'tefProvider')
    ?paymentOptions.tefProvider:(process.env.PDV_TEF_BRIDGE_EXE
    ?createLocalTefProvider({executable:process.env.PDV_TEF_BRIDGE_EXE})
    :(process.env.PDV_PAYGO_API_URL&&process.env.PDV_PAYGO_INTEGRATION_KEY&&(process.env.PDV_PAYGO_TERMINAL_ID||process.env.PDV_PAYGO_TERMINAL_MAP)
      ?createPayGoControlPayProvider({
        baseUrl:process.env.PDV_PAYGO_API_URL,
        integrationKey:process.env.PDV_PAYGO_INTEGRATION_KEY,
        terminalId:process.env.PDV_PAYGO_TERMINAL_ID,
        terminalMap:process.env.PDV_PAYGO_TERMINAL_MAP?JSON.parse(process.env.PDV_PAYGO_TERMINAL_MAP):null
      }):null));
  const paymentIntents=createPaymentIntentService({db,sales:coreSales,now,idFactory,
    pixStatic:configuredStaticPix,pixProvider:paymentOptions.pixProvider||null,tefProvider});
  const originalCompleteSale=coreSales.completeSale;
  coreSales.completeSale=(saleId,input={})=>withTransaction(db,()=>{
    const linked=paymentIntents.validateCheckout(saleId,input.payments||[]);
    const result=originalCompleteSale(saleId,input);
    paymentIntents.consumeCheckout(saleId,linked);
    return result;
  });
  const originalCancelSale=coreSales.cancelSale;
  coreSales.cancelSale=(saleId,input={})=>{
    paymentIntents.assertCancellationAllowed(saleId);
    return originalCancelSale(saleId,input);
  };
  const availableSales=createAvailabilitySaleService({db,baseSales:coreSales,logistics,stockRequirementsResolver:resolveStockRequirements,now});
  const sales=createPromotionSaleService({db,baseSales:availableSales,promotionService:kitsCombos,commercialPricingService:commercialPricing,now});
  const orders=createSalesOrderService({db,sales,logistics,authorization,now,idFactory});
  const wholesale=createWholesaleService({db,modules,orders,pricing:commercialPricing,authorization,now});
  const returns=createReturnService({db,outbox,authorization,now,idFactory,commissionService:commissions,cashSessionResolver:terminalId=>cash.getOpenSession(terminalId)});
  const finance=createFinanceService({db,now,idFactory});
  const procurement=createProcurementService({db,inventory,finance,authorization,now,idFactory});
  const reports=createReportingService({db,now});
  const printing=createPrintService({db,now,idFactory});const nonFiscalPrinting=createNonFiscalPrintService({printService:printing,storeName:receiptOptions.storeName||'ArtiSys',width:receiptOptions.width||42,idFactory});
  const kitchen=createKitchenService({db,now,idFactory});const baseRestaurant=createRestaurantService({db,outbox,authorization,now,idFactory});const restaurant=createConfiguredRestaurantService({db,baseService:baseRestaurant,kitchenService:kitchen,now});const restaurantSettlement=createRestaurantSettlementService({db,modules,sales,authorization,now,idFactory});
  const mobileDevices=createMobileDeviceService({db,now,idFactory});deviceAccess=createDeviceAccessService({mobileDevices});const restaurantReports=createRestaurantReportingService({db});const pizzeria=createPizzeriaService({db,modules,catalogCustomization,recipes,now,idFactory});const configuredItemPricing=createConfiguredItemPricingService({catalog,catalogCustomization,pizzeria});const publicOrdering=createPublicOrderingService({db,modules,catalog,catalogCustomization,configuredItemPricing,restaurant,productPhotos,now});const delivery=createDeliveryService({db,modules,sales,kitchen,configuredItemPricing,now,idFactory});const fastFood=createFastFoodService({db,modules,sales,kitchen,now,idFactory});const marketBakery=createMarketBakeryService({db,modules,sales,now,idFactory,readScale});const retail=createRetailService({db,modules,sales,now,idFactory});
  const terminalOptions={db,now,idFactory,serverVersion,minimumTerminalVersion};if(Array.isArray(capabilities))terminalOptions.capabilities=capabilities;const terminals=createTerminalRegistry(terminalOptions);const mutations=createMutationCoordinator({db,now});const imports=createImportService({db,catalog,inventory,authorization,now,idFactory});const logger=createSystemLogger({db,now,retention:logRetention});const pilot=createPilotService({db,authorization,now});
  const resolvedBackupDir=dbPath!==':memory:'?(backupDir||path.join(path.dirname(dbPath),'backups')):null;const backups=resolvedBackupDir?createBackupService({db,dbPath,backupDir:resolvedBackupDir,authorization,now,appVersion,retention:backupRetention}):null;
  const health=createSystemHealth({db,version:appVersion,backupStatus:()=>backups?backups.getBackupStatus():({count:0,latest:null,pendingRestore:false})});const resolvedDiagnosticsDir=dbPath!==':memory:'?(diagnosticsDir||path.join(path.dirname(dbPath),'diagnostics')):null;const diagnostics=resolvedDiagnosticsDir?createDiagnosticPackage({db,health,settings,logger,authorization,diagnosticsDir:resolvedDiagnosticsDir,version:appVersion,now,idFactory}):null;
  registerInventoryEffects({bus,inventoryService:inventory,effectStore,recipeService:recipes,logisticsService:logistics});registerRetailEffects({bus,retailService:retail,effectStore});registerCashEffects({bus,cashService:cash,effectStore});registerReturnEffects({bus,inventoryService:inventory,cashService:cash,effectStore,recipeService:recipes});registerPrintEffects({bus,effectStore,printService:printing,saleService:sales,settings,...receiptOptions});registerNonFiscalEffects({bus,effectStore,cashService:cash,nonFiscalPrintService:nonFiscalPrinting});registerRestaurantEffects({bus,effectStore,restaurantService:restaurant,kitchenService:kitchen,nonFiscalPrintService:nonFiscalPrinting});
  const dispatcher=new DomainEventDispatcher({bus,outbox});
  return {db,outbox,effectStore,bus,dispatcher,paymentIntents,authorization,profiles,accessProfiles:profiles,accessSecurity,catalog,account,productPhotos,catalogCustomization,configuredItemPricing,kitsCombos,inventory,logistics,procurement,orders,wholesale,commercialPricing,recipes,sales,commissions,cash,returns,finance,reports,printing,nonFiscalPrinting,modules,onboarding,mobileAccess,hardwareCompatibility,restaurant,restaurantSettlement,kitchen,mobileDevices,deviceAccess,restaurantReports,publicOrdering,pizzeria,delivery,fastFood,marketBakery,retail,terminals,mutations,backups,settings,imports,logger,health,diagnostics,pilot,backupDir:resolvedBackupDir,diagnosticsDir:resolvedDiagnosticsDir,dispatchPending:()=>dispatcher.dispatchPending(),close(){db.close();}};
}
module.exports={createPdvRuntime};
