<script setup lang="ts">
import { reactive, ref } from "vue";
const products = ref([{ productId: "P001", productName: "产品A" }]);
const result = reactive({ list: [{ productId: "P001", productName: "产品A" }] });
const query = reactive({ productId: "", page: 1 });
const createForm = reactive({ productName: "" });
const editForm = reactive({ productId: "P001", productName: "产品A" });
const deleteForm = reactive({ productId: "P001" });
function queryProducts() {}
function createProduct() {}
function updateProduct() {}
function deleteProduct() {}
</script>

<template>
  <section aria-label="菜单1">
    <form aria-label="产品查询" @submit.prevent="queryProducts">
      <label for="product">产品</label>
      <select id="product" v-model="query.productId">
        <option v-for="product in products" :key="product.productId" :value="product.productId">{{ product.productName }}</option>
      </select>
      <input aria-label="页码" type="number" v-model.number="query.page">
    </form>
    <ul aria-label="产品列表">
      <li v-for="product in result.list" :key="product.productId">{{ product.productName }}</li>
    </ul>
    <form aria-label="新增产品" @submit.prevent="createProduct">
      <input aria-label="产品名称" v-model="createForm.productName" required>
    </form>
    <form aria-label="修改产品" @submit.prevent="updateProduct">
      <input aria-label="产品ID" v-model="editForm.productId" required>
      <input aria-label="产品名称" v-model="editForm.productName" required>
    </form>
    <form aria-label="删除产品" @submit.prevent="deleteProduct">
      <input aria-label="产品ID" v-model="deleteForm.productId" required>
    </form>
  </section>
</template>
