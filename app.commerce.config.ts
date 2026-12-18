import { defineConfig } from "@adobe/aio-commerce-lib-app/config";
import { MENU_CUSTOMERS } from "@adobe/aio-commerce-lib-admin-ui/menu";

export default defineConfig({
  metadata: {
    id: "dhairya-customer-welcome-notifier",
    displayName: "Customer Welcome Notifier",
    description: "Notifies a simulated external welcome service when a new customer account is created via headless storefront registration.",
    version: "1.1.0",
  },
  eventing: {
    commerce: [{
      provider: {
        label: "Customer Welcome Events",
        description: "Customer account save notifications for the welcome service.",
      },
      events: [{
        name: "observer.customer_save_commit_after",
        label: "Customer Saved",
        description: "Detects newly saved customer accounts for welcome notifications.",
        fields: [{ name: "entity_id" }, { name: "email" }, { name: "created_at" }, { name: "updated_at" }],
        runtimeActions: ["welcome-notifications/handle-customer-created"],
      }],
    }],
  },
  adminUi: {
    menu: {
      id: "dhairya_welcome_delivery_history",
      label: "Welcome Delivery History - Dhairya",
      description: "Read-only history of welcome notification attempts per customer.",
      pageTitle: "Welcome Delivery History - Dhairya",
      parentMenu: MENU_CUSTOMERS,
      aclProtected: false,
    },
  },
  installation: {
    customInstallationSteps: [{
      name: "create-delivery-history-indexes",
      description: "Creates the Database Storage indexes for welcome-delivery history (unique attempt ID, customer newest-first).",
      script: "./src/commerce-extensibility-1/installation/create-history-indexes.ts",
    }],
  },
  businessConfig: {
    schema: [{
      name: "welcome_service_base_url",
      type: "url",
      label: "Welcome Service Capture URL",
      default: "https://aisenseapi.com/services/v1/webhook_capture",
    }],
  },
});
